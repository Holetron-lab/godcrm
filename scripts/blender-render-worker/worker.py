import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import fcntl
from fractions import Fraction
import hashlib
import hmac
import json
import logging
import os
from pathlib import Path
import re
import resource
import signal
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

LOG = logging.getLogger('godcrm-blender-worker')
MAX_JSON_BYTES = 2 * 1024 * 1024
TERMINAL_STATES = {'completed', 'failed', 'cancelled'}
JOB_FIELDS = {
    'id', 'title', 'status', 'space_id', 'agent_user_id', 'assigned_worker',
    'template_id', 'template_sha256', 'template_url', 'parameters_json', 'claim_id', 'result_url',
    'result_file_id', 'result_sha256', 'error', 'started_at', 'finished_at',
}
PILOT_PARAMETERS = {
    'width': 720,
    'height': 1280,
    'fps': 24,
    'frames': 120,
    'engine': 'BLENDER_EEVEE_NEXT',
}


class WorkerError(Exception):
    pass


class TransientError(WorkerError):
    pass


@dataclass(frozen=True)
class Template:
    script: Path
    sha256: str


@dataclass(frozen=True)
class Job:
    row_id: int
    template_id: str
    parameters: dict
    script: Path


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def strict_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise WorkerError('duplicate_json_key')
        result[key] = value
    return result


def read_json(path, limit=MAX_JSON_BYTES):
    raw = path.read_bytes()
    if len(raw) > limit:
        raise WorkerError('json_too_large')
    try:
        return json.loads(raw, object_pairs_hook=strict_object)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise WorkerError('invalid_json') from exc


def require_keys(value, keys, reason):
    if not isinstance(value, dict) or set(value) != set(keys):
        raise WorkerError(reason)


def integer(value, reason):
    if isinstance(value, bool) or not isinstance(value, int):
        raise WorkerError(reason)
    return value


def load_config(path):
    value = read_json(path)
    keys = {
        'base_url', 'space_id', 'table_id', 'agent_user_id', 'worker_id',
        'blender_path', 'ffmpeg_path', 'ffprobe_path', 'sandbox_exec_path',
        'state_dir', 'poll_seconds', 'render_timeout_seconds', 'max_output_bytes',
    }
    require_keys(value, keys, 'invalid_config_fields')
    if value['base_url'] != 'https://app.godcrm.ai':
        raise WorkerError('master_a_required')
    if value['space_id'] != 7828 or isinstance(value['space_id'], bool):
        raise WorkerError('space_scope_mismatch')
    for key in ['table_id', 'agent_user_id']:
        if integer(value[key], 'invalid_config') <= 0:
            raise WorkerError('invalid_config')
    if not isinstance(value['worker_id'], str) or not re.fullmatch(r'[a-z0-9][a-z0-9-]{1,62}', value['worker_id']):
        raise WorkerError('invalid_worker_id')
    for key in ['blender_path', 'ffmpeg_path', 'ffprobe_path', 'sandbox_exec_path', 'state_dir']:
        if not isinstance(value[key], str) or not Path(value[key]).is_absolute():
            raise WorkerError(f'invalid_{key}')
    if Path(value['state_dir']) == Path('/'):
        raise WorkerError('invalid_state_dir')
    if integer(value['poll_seconds'], 'invalid_poll_seconds') not in range(2, 61):
        raise WorkerError('invalid_poll_seconds')
    if integer(value['render_timeout_seconds'], 'invalid_render_timeout') not in range(10, 1801):
        raise WorkerError('invalid_render_timeout')
    if integer(value['max_output_bytes'], 'invalid_output_limit') not in range(1, 100 * 1024 * 1024 + 1):
        raise WorkerError('invalid_output_limit')
    return value


def sha256_file(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def load_templates(root):
    root = Path(root).resolve()
    manifest = read_json(root / 'manifest.json', 65536)
    require_keys(manifest, {'version', 'templates'}, 'invalid_template_manifest')
    if manifest['version'] != 1 or not isinstance(manifest['templates'], dict):
        raise WorkerError('invalid_template_manifest')
    result = {}
    for template_id, entry in manifest['templates'].items():
        if not re.fullmatch(r'[a-z0-9][a-z0-9-]{2,79}', template_id):
            raise WorkerError('invalid_template_id')
        require_keys(entry, {'path', 'sha256'}, 'invalid_template_entry')
        if not re.fullmatch(r'[a-f0-9]{64}', entry['sha256']):
            raise WorkerError('invalid_template_hash')
        relative = Path(entry['path'])
        if relative.is_absolute() or '..' in relative.parts:
            raise WorkerError('invalid_template_path')
        script = (root / relative).resolve()
        if root not in script.parents or not script.is_file():
            raise WorkerError('template_not_found')
        actual = sha256_file(script)
        if not hmac.compare_digest(actual, entry['sha256']):
            raise WorkerError('template_hash_mismatch')
        result[template_id] = Template(script=script, sha256=actual)
    return result


def atomic_write(path, data):
    temporary = path.with_name(f'.{path.name}.{uuid.uuid4().hex}.tmp')
    try:
        with temporary.open('xb') as stream:
            stream.write(data)
        temporary.chmod(0o600)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def prepare_templates(row, config, client, root):
    root = Path(root).resolve()
    client.templates = load_templates(root)
    data = row.get('data')
    source_url = data.get('template_url') if isinstance(data, dict) else None
    if source_url in (None, ''):
        return
    if (
        row.get('table_id') != config['table_id'] or data.get('status') != 'queued'
        or data.get('space_id') != config['space_id']
        or data.get('agent_user_id') != config['agent_user_id']
        or data.get('assigned_worker') != config['worker_id']
    ):
        raise WorkerError('job_scope_mismatch')
    template_id = data.get('template_id')
    expected_sha256 = data.get('template_sha256')
    if not isinstance(template_id, str) or not re.fullmatch(r'[a-z0-9][a-z0-9-]{2,79}', template_id):
        raise WorkerError('invalid_template_id')
    if not isinstance(expected_sha256, str) or not re.fullmatch(r'[a-f0-9]{64}', expected_sha256):
        raise WorkerError('invalid_template_hash')
    current = client.templates.get(template_id)
    if current:
        if hmac.compare_digest(current.sha256, expected_sha256):
            return
        raise WorkerError('template_id_conflict')
    if not isinstance(source_url, str):
        raise WorkerError('template_url_denied')
    parsed = urllib.parse.urlsplit(source_url)
    allowed_prefixes = ('/uploads/blender-worker/', f"/uploads/spaces/{config['space_id']}/")
    if (
        parsed.scheme != 'https'
        or parsed.netloc != 'app.godcrm.ai' or parsed.query or parsed.fragment
        or not parsed.path.startswith(allowed_prefixes) or not parsed.path.endswith('.py')
    ):
        raise WorkerError('template_url_denied')
    source = client._open('GET', source_url, None, None, 262144)
    actual_sha256 = hashlib.sha256(source).hexdigest()
    if not hmac.compare_digest(actual_sha256, expected_sha256):
        raise WorkerError('template_hash_mismatch')
    try:
        compile(source, template_id, 'exec')
    except (SyntaxError, ValueError, TypeError) as exc:
        raise WorkerError('invalid_template_syntax') from exc
    relative = Path('templates') / f'{template_id.replace("-", "_")}.py'
    target = (root / relative).resolve()
    if root not in target.parents:
        raise WorkerError('invalid_template_path')
    if target.exists():
        if not hmac.compare_digest(sha256_file(target), expected_sha256):
            raise WorkerError('template_id_conflict')
    else:
        target.parent.mkdir(exist_ok=True)
        atomic_write(target, source)
    manifest_path = root / 'manifest.json'
    manifest = read_json(manifest_path, 65536)
    manifest['templates'][template_id] = {'path': str(relative), 'sha256': expected_sha256}
    atomic_write(manifest_path, (json.dumps(manifest, indent=2) + '\n').encode())
    client.templates = load_templates(root)
    LOG.info('Установил шаблон %s', template_id)


def validate_job(row, config, templates):
    if integer(row.get('id'), 'invalid_job_id') <= 0 or row.get('table_id') != config['table_id']:
        raise WorkerError('job_scope_mismatch')
    data = row.get('data')
    if not isinstance(data, dict) or not set(data).issubset(JOB_FIELDS):
        raise WorkerError('unknown_job_field')
    if data.get('status') not in {'queued', 'rendering', 'cancel_requested', 'completed'}:
        raise WorkerError('job_not_claimable')
    if data.get('space_id') != config['space_id'] or data.get('agent_user_id') != config['agent_user_id']:
        raise WorkerError('job_scope_mismatch')
    if data.get('assigned_worker') != config['worker_id']:
        raise WorkerError('worker_scope_mismatch')
    template_id = data.get('template_id')
    template = templates.get(template_id)
    if not template or not isinstance(data.get('template_sha256'), str) or not hmac.compare_digest(template.sha256, data['template_sha256']):
        raise WorkerError('template_denied')
    try:
        parameters = json.loads(data.get('parameters_json', ''), object_pairs_hook=strict_object)
    except (json.JSONDecodeError, TypeError) as exc:
        raise WorkerError('invalid_job_parameters') from exc
    require_keys(parameters, PILOT_PARAMETERS, 'invalid_job_parameters')
    for key, expected in PILOT_PARAMETERS.items():
        allowed = {120, 216} if key == 'frames' else {'BLENDER_EEVEE_NEXT', 'CYCLES'} if key == 'engine' else {expected}
        if type(parameters[key]) is not type(expected) or parameters[key] not in allowed:
            raise WorkerError('pilot_parameters_required')
    return Job(row_id=row['id'], template_id=template_id, parameters=parameters, script=template.script)


class Ledger:
    def __init__(self, path):
        self.db = sqlite3.connect(path)
        self.db.execute('PRAGMA journal_mode=WAL')
        self.db.execute('''CREATE TABLE IF NOT EXISTS jobs (
            row_id INTEGER PRIMARY KEY,
            claim_id TEXT NOT NULL UNIQUE,
            state TEXT NOT NULL,
            output_sha256 TEXT,
            upload_json TEXT,
            updated_at TEXT NOT NULL
        )''')
        self.db.commit()

    def create(self, row_id, claim_id):
        self.db.execute('INSERT INTO jobs (row_id, claim_id, state, updated_at) VALUES (?, ?, ?, ?)', (row_id, claim_id, 'claiming', utc_now()))
        self.db.commit()

    def requeue(self, row_id, claim_id):
        self.db.execute("UPDATE jobs SET claim_id = ?, state = 'claiming', output_sha256 = NULL, upload_json = NULL, updated_at = ? WHERE row_id = ?", (claim_id, utc_now(), row_id))
        self.db.commit()

    def get(self, row_id):
        cursor = self.db.execute('SELECT row_id, claim_id, state, output_sha256, upload_json FROM jobs WHERE row_id = ?', (row_id,))
        row = cursor.fetchone()
        if not row:
            return None
        return {
            'row_id': row[0], 'claim_id': row[1], 'state': row[2],
            'output_sha256': row[3], 'upload': json.loads(row[4]) if row[4] else None,
        }

    def pending(self):
        rows = self.db.execute('SELECT row_id FROM jobs WHERE state NOT IN (?, ?, ?)', tuple(TERMINAL_STATES)).fetchall()
        return [row[0] for row in rows]

    def set_state(self, row_id, state):
        self.db.execute('UPDATE jobs SET state = ?, updated_at = ? WHERE row_id = ?', (state, utc_now(), row_id))
        self.db.commit()

    def set_rendered(self, row_id, output_sha256):
        self.db.execute('UPDATE jobs SET state = ?, output_sha256 = ?, updated_at = ? WHERE row_id = ?', ('rendered', output_sha256, utc_now(), row_id))
        self.db.commit()

    def set_uploaded(self, row_id, receipt):
        self.db.execute('UPDATE jobs SET state = ?, upload_json = ?, updated_at = ? WHERE row_id = ?', ('uploaded', json.dumps(receipt, separators=(',', ':')), utc_now(), row_id))
        self.db.commit()

    def close(self):
        self.db.close()


def job_work_dir(config, row_id):
    root = Path(config['state_dir']).resolve()
    work = (root / 'jobs' / str(row_id)).resolve()
    if root not in work.parents:
        raise WorkerError('invalid_work_dir')
    work.mkdir(parents=True, exist_ok=True, mode=0o700)
    (work / 'tmp').mkdir(exist_ok=True, mode=0o700)
    (work / 'home').mkdir(exist_ok=True, mode=0o700)
    return work


def execute_job(row, config, client, ledger, renderer):
    job = validate_job(row, config, client.templates)
    record = ledger.get(job.row_id)
    if record and record['state'] == 'completed':
        LOG.info('Пропустил задание %s: уже completed', job.row_id)
        return record['upload']
    LOG.info('Взял задание %s (%s)', job.row_id, job.template_id)
    if record and row['data']['status'] == 'queued' and record['state'] in {'failed', 'cancelled'}:
        ledger.requeue(job.row_id, str(uuid.uuid4()))
        record = ledger.get(job.row_id)
    if not record and row['data']['status'] != 'queued':
        raise WorkerError('job_not_claimable')
    if not record:
        ledger.create(job.row_id, str(uuid.uuid4()))
        record = ledger.get(job.row_id)
    claim_id = record['claim_id']
    client.verify_scope()
    if row['data']['status'] == 'cancel_requested':
        client.cancel(job, claim_id)
        ledger.set_state(job.row_id, 'cancelled')
        raise WorkerError('cancelled')
    if record['state'] == 'claiming':
        client.claim(job, claim_id)
        ledger.set_state(job.row_id, 'claiming_confirmed')
        record = ledger.get(job.row_id)
    if record['state'] == 'rendering':
        client.fail(job, claim_id, 'render_interrupted')
        ledger.set_state(job.row_id, 'failed')
        raise WorkerError('render_interrupted')
    if record['state'] == 'claiming_confirmed':
        LOG.info('Рендерю задание %s', job.row_id)
        ledger.set_state(job.row_id, 'rendering')
        def cancel_check():
            current = client.get_row(job.row_id)['data']
            return current.get('status') == 'cancel_requested' or current.get('claim_id') != claim_id
        try:
            output_sha256 = renderer(job, job_work_dir(config, job.row_id), cancel_check)
        except WorkerError as exc:
            if str(exc) == 'cancelled':
                client.cancel(job, claim_id)
                ledger.set_state(job.row_id, 'cancelled')
            else:
                client.fail(job, claim_id, str(exc)[:120])
                ledger.set_state(job.row_id, 'failed')
            raise
        ledger.set_rendered(job.row_id, output_sha256)
        record = ledger.get(job.row_id)
    if record['state'] == 'rendered':
        output = job_work_dir(config, job.row_id) / 'result.mp4'
        if not output.is_file() or sha256_file(output) != record['output_sha256']:
            client.fail(job, claim_id, 'render_output_missing')
            ledger.set_state(job.row_id, 'failed')
            raise WorkerError('render_output_missing')
        LOG.info('Загружаю задание %s', job.row_id)
        receipt = client.upload_result(job, claim_id, output, record['output_sha256'])
        ledger.set_uploaded(job.row_id, receipt)
        record = ledger.get(job.row_id)
    if record['state'] == 'uploaded':
        client.verify_result(job, record['upload'], record['output_sha256'])
        client.complete(job, claim_id, record['upload'], record['output_sha256'])
        ledger.set_state(job.row_id, 'completed')
        LOG.info('Готово задание %s: %s', job.row_id, record['upload']['url'])
    return record['upload']


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise WorkerError('redirect_denied')


class CrmClient:
    def __init__(self, config, templates, token, opener=None):
        if not token:
            raise WorkerError('token_required')
        self.config = config
        self.templates = templates
        self.token = token
        self.opener = opener or urllib.request.build_opener(NoRedirect())

    def request(self, method, path, body=None, content_type=None, limit=MAX_JSON_BYTES):
        if not path.startswith('/api/v3/'):
            raise WorkerError('invalid_api_path')
        return self._open(method, self.config['base_url'] + path, body, content_type, limit)

    def _open(self, method, url, body, content_type, limit):
        headers = {'Authorization': f'Bearer {self.token}', 'Accept': 'application/json'}
        if content_type:
            headers['Content-Type'] = content_type
        request = urllib.request.Request(url, data=body, headers=headers, method=method)
        try:
            with self.opener.open(request, timeout=120) as response:
                raw = response.read(limit + 1)
        except WorkerError:
            raise
        except urllib.error.HTTPError as exc:
            if exc.code == 429 or exc.code >= 500:
                raise TransientError(f'http_{exc.code}') from exc
            raise WorkerError(f'http_{exc.code}') from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise TransientError('network_unavailable') from exc
        if len(raw) > limit:
            raise WorkerError('response_too_large')
        return raw

    def json_request(self, method, path, payload=None):
        body = json.dumps(payload, separators=(',', ':')).encode() if payload is not None else None
        raw = self.request(method, path, body, 'application/json' if body else None)
        try:
            response = json.loads(raw, object_pairs_hook=strict_object)
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise WorkerError('invalid_api_response') from exc
        if not isinstance(response, dict) or response.get('success') is not True:
            raise WorkerError('api_request_denied')
        return response.get('data')

    def verify_scope(self):
        identity = self.json_request('GET', '/api/v3/auth/me')
        if identity.get('user', {}).get('id') != self.config['agent_user_id']:
            raise WorkerError('agent_scope_mismatch')
        tables = self.json_request('GET', f"/api/v3/spaces/{self.config['space_id']}/tables-available")
        if not isinstance(tables, list) or not any(table.get('table_id') == self.config['table_id'] for table in tables):
            raise WorkerError('table_scope_mismatch')

    def list_queued(self):
        filter_value = json.dumps({'status': 'queued', 'assigned_worker': self.config['worker_id']}, separators=(',', ':'))
        query = urllib.parse.urlencode({'filter': filter_value, 'limit': 100, 'sortColumn': '__row_id', 'sortDirection': 'asc'})
        data = self.json_request('GET', f"/api/v3/tables/{self.config['table_id']}/rows?{query}")
        if not isinstance(data, dict) or not isinstance(data.get('rows'), list):
            raise WorkerError('invalid_job_list')
        return data['rows']

    def get_row(self, row_id):
        data = self.json_request('GET', f"/api/v3/tables/{self.config['table_id']}/rows/{row_id}")
        if not isinstance(data, dict) or not isinstance(data.get('row'), dict):
            raise WorkerError('invalid_job_response')
        return data['row']

    def update(self, row_id, fields):
        self.json_request('PUT', f"/api/v3/tables/{self.config['table_id']}/rows/{row_id}", {'data': fields})

    def check_owner(self, job, claim_id):
        data = self.get_row(job.row_id)['data']
        if data.get('claim_id') != claim_id or data.get('assigned_worker') != self.config['worker_id']:
            raise WorkerError('claim_ownership_lost')
        return data

    def claim(self, job, claim_id):
        self.update(job.row_id, {'status': 'rendering', 'claim_id': claim_id, 'started_at': utc_now(), 'error': ''})
        self.check_owner(job, claim_id)

    def complete(self, job, claim_id, receipt, output_sha256):
        self.check_owner(job, claim_id)
        self.update(job.row_id, {
            'status': 'completed', 'result_url': receipt['url'], 'result_file_id': receipt['file_id'],
            'result_sha256': output_sha256, 'finished_at': utc_now(), 'error': '',
        })

    def fail(self, job, claim_id, reason):
        self.check_owner(job, claim_id)
        self.update(job.row_id, {'status': 'failed', 'error': reason, 'finished_at': utc_now()})

    def cancel(self, job, claim_id):
        self.check_owner(job, claim_id)
        self.update(job.row_id, {'status': 'cancelled', 'error': 'cancelled_by_user', 'finished_at': utc_now()})

    def reject(self, row_id, reason):
        self.update(row_id, {'status': 'failed', 'error': reason, 'finished_at': utc_now()})

    def upload_result(self, job, claim_id, output_path, output_sha256):
        description = f'blender-render:{job.row_id}:{claim_id}'
        query = urllib.parse.urlencode({
            'spaceId': self.config['space_id'], 'tableId': self.config['table_id'],
            'rowId': job.row_id, 'limit': 100,
        })
        try:
            existing = self.json_request('GET', f'/api/v3/files?{query}')
        except WorkerError as exc:
            if str(exc) != 'http_403':
                raise
            existing = {}
        for item in existing.get('files', []) if isinstance(existing, dict) else []:
            if item.get('description') == description:
                return self.receipt(item, output_path.stat().st_size)
        boundary = '----godcrm-' + uuid.uuid4().hex
        parts = []
        for name, value in [
            ('description', description), ('spaceId', self.config['space_id']),
            ('tableId', self.config['table_id']), ('rowId', job.row_id), ('visibility', 'internal'),
        ]:
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
        filename = f'{job.template_id}-{job.row_id}.mp4'
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="{filename}"\r\nContent-Type: video/mp4\r\n\r\n'.encode())
        parts.append(output_path.read_bytes())
        parts.append(f'\r\n--{boundary}--\r\n'.encode())
        raw = self.request('POST', '/api/v3/files/upload', b''.join(parts), f'multipart/form-data; boundary={boundary}', self.config['max_output_bytes'] + MAX_JSON_BYTES)
        try:
            response = json.loads(raw, object_pairs_hook=strict_object)
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise WorkerError('invalid_upload_response') from exc
        if response.get('success') is not True:
            raise WorkerError('upload_denied')
        return self.receipt(response.get('data'), output_path.stat().st_size)

    def receipt(self, item, expected_size):
        if not isinstance(item, dict):
            raise WorkerError('invalid_upload_response')
        receipt = {'file_id': item.get('id') or item.get('file_id'), 'url': item.get('url'), 'size': item.get('size')}
        if not isinstance(receipt['file_id'], str) or not re.fullmatch(r'[A-Za-z0-9_-]{3,160}', receipt['file_id']):
            raise WorkerError('invalid_upload_response')
        prefix = f"/uploads/spaces/{self.config['space_id']}/"
        if not isinstance(receipt['url'], str) or not receipt['url'].startswith(prefix) or '..' in receipt['url'] or '?' in receipt['url']:
            raise WorkerError('invalid_result_url')
        if receipt['size'] != expected_size:
            raise WorkerError('uploaded_size_mismatch')
        return receipt

    def verify_result(self, job, receipt, output_sha256):
        raw = self._open('GET', self.config['base_url'] + receipt['url'], None, None, self.config['max_output_bytes'])
        if len(raw) != receipt['size'] or not hmac.compare_digest(hashlib.sha256(raw).hexdigest(), output_sha256):
            raise WorkerError('uploaded_hash_mismatch')


def stop_process(process):
    try:
        os.killpg(process.pid, signal.SIGTERM)
        process.wait(timeout=5)
    except (ProcessLookupError, subprocess.TimeoutExpired):
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait(timeout=5)


def resource_limits(timeout, output_limit):
    def apply():
        resource.setrlimit(resource.RLIMIT_CPU, (timeout * 2 + 1, timeout * 2 + 1))
        resource.setrlimit(resource.RLIMIT_FSIZE, (output_limit, output_limit))
        resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
    return apply


def sandbox_profile(work_dir, template_root, blender_app):
    quote = lambda path: json.dumps(str(path))
    return f'''(version 1)
(deny default)
(allow process*)
(allow signal (target same-sandbox))
(allow mach-lookup)
(allow ipc-posix-shm (ipc-posix-name "apple.cfprefs.daemonv1") (ipc-posix-name "apple.cfprefs.501v1"))
(allow iokit-open-user-client
    (iokit-user-client-class "IOSurfaceRootUserClient")
    (iokit-user-client-class "AMDRadeonX4000_AMDAccelDevice")
    (iokit-user-client-class "AMDRadeonX4000_AMDAccelSharedUserClient"))
(allow sysctl-read)
(allow file-read-metadata)
(allow file-read-data (literal "/"))
(allow file-read* (subpath "/System") (subpath "/Library") (subpath "/usr") (subpath "/dev") (subpath {quote(blender_app)}) (subpath {quote(template_root)}))
(allow file-read* (subpath {quote(work_dir)}))
(allow file-write* (subpath {quote(work_dir)}) (literal "/dev/null"))
'''


def verify_video(output, parameters, config):
    probe = subprocess.run([
        config['ffprobe_path'], '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=codec_name,width,height,r_frame_rate,nb_frames,duration',
        '-of', 'json', str(output),
    ], capture_output=True, timeout=60)
    if probe.returncode != 0:
        raise WorkerError('invalid_video')
    try:
        streams = json.loads(probe.stdout, object_pairs_hook=strict_object)['streams']
        stream = streams[0]
        valid = (
            len(streams) == 1 and stream['codec_name'] == 'h264'
            and stream['width'] == parameters['width'] and stream['height'] == parameters['height']
            and Fraction(stream['r_frame_rate']) == parameters['fps']
            and int(stream['nb_frames']) == parameters['frames']
            and abs(float(stream['duration']) - parameters['frames'] / parameters['fps']) < 0.05
        )
    except (ValueError, KeyError, IndexError, TypeError, json.JSONDecodeError) as exc:
        raise WorkerError('invalid_video_metadata') from exc
    if not valid:
        raise WorkerError('video_contract_mismatch')
    decoded = subprocess.run([
        config['ffmpeg_path'], '-v', 'error', '-i', str(output), '-f', 'null', '-',
    ], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=120)
    if decoded.returncode != 0 or decoded.stderr:
        raise WorkerError('video_decode_failed')


class BlenderRenderer:
    def __init__(self, config):
        self.config = config

    def __call__(self, job, work_dir, cancel_check):
        output = work_dir / 'result.mp4'
        request_path = work_dir / 'render-request.json'
        profile_path = work_dir / 'renderer.sb'
        log_path = work_dir / 'blender.log'
        request_path.write_text(json.dumps({**job.parameters, 'output': str(output)}, separators=(',', ':')))
        request_path.chmod(0o600)
        blender_app = next((path for path in Path(self.config['blender_path']).parents if path.suffix == '.app'), Path(self.config['blender_path']).parent)
        profile_path.write_text(sandbox_profile(work_dir, job.script.parent, blender_app))
        preferences = work_dir / 'home' / 'Library' / 'Preferences'
        preferences.mkdir(parents=True, exist_ok=True, mode=0o700)
        (work_dir / 'tmp').mkdir(parents=True, exist_ok=True, mode=0o700)
        (preferences / '.GlobalPreferences.plist').write_text('<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>AppleLocale</key><string>en_US</string></dict></plist>')
        command = [self.config['blender_path'], '--background', '--factory-startup', '--threads', '2', '--python', str(job.script), '--', '--request', str(request_path)]
        if sys.platform == 'darwin':
            command = [self.config['sandbox_exec_path'], '-f', str(profile_path)] + command
        env = {
            'HOME': str(work_dir / 'home'), 'TMPDIR': str(work_dir / 'tmp'),
            'PATH': '/usr/bin:/bin', 'LANG': 'en_US.UTF-8',
        }
        with log_path.open('wb') as log:
            process = subprocess.Popen(
                command, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
                env=env, start_new_session=True,
                preexec_fn=resource_limits(self.config['render_timeout_seconds'], self.config['max_output_bytes']),
            )
            process.args = command
            deadline = time.monotonic() + self.config['render_timeout_seconds']
            while process.poll() is None:
                if cancel_check():
                    stop_process(process)
                    raise WorkerError('cancelled')
                if time.monotonic() >= deadline:
                    stop_process(process)
                    raise WorkerError('render_timeout')
                time.sleep(1)
        if process.returncode != 0:
            raise WorkerError('render_failed')
        if not output.is_file() or not 0 < output.stat().st_size <= self.config['max_output_bytes']:
            raise WorkerError('render_output_invalid')
        verify_video(output, job.parameters, self.config)
        return sha256_file(output)


def check_tools(config):
    for key in ['blender_path', 'ffmpeg_path', 'ffprobe_path']:
        if not Path(config[key]).is_file():
            raise WorkerError(f'missing_{key}')
    if sys.platform == 'darwin' and not Path(config['sandbox_exec_path']).is_file():
        raise WorkerError('missing_sandbox_exec')
    version = subprocess.run([config['blender_path'], '--version'], capture_output=True, text=True, timeout=20)
    if version.returncode != 0 or not version.stdout.startswith('Blender 4.4.3'):
        raise WorkerError('blender_4_4_3_required')


def acquire_lock(path):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    stream = path.open('w')
    try:
        fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError as exc:
        stream.close()
        raise WorkerError('worker_already_running') from exc
    return stream


def run_once(config, client, ledger, renderer):
    client.templates = load_templates(Path(__file__).parent)
    for row_id in ledger.pending():
        row = client.get_row(row_id)
        try:
            execute_job(row, config, client, ledger, renderer)
        except TransientError:
            raise
        except WorkerError as exc:
            LOG.warning('Pending job %s stopped: %s', row_id, exc)
    for row in client.list_queued():
        try:
            prepare_templates(row, config, client, Path(__file__).parent)
            execute_job(row, config, client, ledger, renderer)
        except TransientError:
            raise
        except WorkerError as exc:
            LOG.warning('Job %s refused: %s', row.get('id'), exc)
            data = row.get('data', {})
            if all(data.get(key) == config[key] for key in ['space_id', 'agent_user_id']) and data.get('assigned_worker') == config['worker_id']:
                client.reject(row['id'], str(exc)[:120])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--config', required=True)
    parser.add_argument('--once', action='store_true')
    parser.add_argument('--preflight', action='store_true')
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(message)s')
    config = load_config(Path(args.config))
    state = Path(config['state_dir'])
    state.mkdir(parents=True, exist_ok=True, mode=0o700)
    state.chmod(0o700)
    lock = acquire_lock(state / 'worker.lock')
    templates = load_templates(Path(__file__).parent)
    client = CrmClient(config, templates, os.environ.get('GODCRM_TOKEN', ''))
    check_tools(config)
    client.verify_scope()
    if args.preflight:
        print(json.dumps({'ok': True, 'space_id': config['space_id'], 'worker_id': config['worker_id'], 'templates': sorted(templates)}))
        return 0
    ledger = Ledger(state / 'ledger.sqlite3')
    renderer = BlenderRenderer(config)
    try:
        while True:
            try:
                run_once(config, client, ledger, renderer)
            except TransientError as exc:
                LOG.warning('CRM temporarily unavailable: %s', exc)
            if args.once:
                return 0
            time.sleep(config['poll_seconds'])
    finally:
        ledger.close()
        lock.close()


if __name__ == '__main__':
    try:
        sys.exit(main())
    except WorkerError as exc:
        LOG.error('%s', exc)
        sys.exit(1)
