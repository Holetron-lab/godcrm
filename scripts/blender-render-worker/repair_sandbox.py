import datetime
import fcntl
import hashlib
import hmac
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import pwd
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

LABEL = 'ai.godcrm.blender-render-worker'
EXPECTED_HOME = Path('/Users/a69')
EXPECTED_ACCOUNT = 'a69'
EXPECTED_WORKER_ID = 'joel-imac-2017'
CURRENT_WORKER_SHA256 = '7df4df7a357d086a24a486fe72d68180c5ac9ea797d95fe1692f429a8ccf6c5d'
WORKER_URL = 'https://app.godcrm.ai/uploads/blender-worker/1796492217803_worker.py'
WORKER_SHA256 = '2914293cdccab8ba1d86ab05be17a089d695c8bd7355a9ee551eab6f46453fb9'
MAX_PACKAGE_BYTES = 16 * 1024 * 1024
MAX_WORKER_BYTES = 262144


class RepairError(Exception):
    pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise RepairError('worker_redirect_denied')


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def atomic_write(path, data, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, temporary = tempfile.mkstemp(prefix=f'.{path.name}.', dir=path.parent)
    try:
        with os.fdopen(descriptor, 'wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def snapshot_package(root, expected_worker_sha256):
    if root.is_symlink() or not root.is_dir():
        raise RepairError('worker_package_invalid')
    paths = [root / name for name in ('worker.py', 'config.json', 'manifest.json')]
    templates = root / 'templates'
    if templates.is_symlink() or not templates.is_dir():
        raise RepairError('template_directory_invalid')
    paths.extend(path for path in sorted(templates.rglob('*')) if not path.is_dir())
    if len(paths) > 64:
        raise RepairError('package_file_limit')
    snapshot = {}
    total = 0
    for path in paths:
        if path.is_symlink() or not path.is_file():
            raise RepairError('package_file_invalid')
        data = path.read_bytes()
        total += len(data)
        if total > MAX_PACKAGE_BYTES:
            raise RepairError('package_size_invalid')
        snapshot[str(path.relative_to(root))] = data
    if not hmac.compare_digest(sha256_bytes(snapshot['worker.py']), expected_worker_sha256):
        raise RepairError('worker_hash_mismatch')
    config = json.loads(snapshot['config.json'])
    if (
        config.get('base_url') != 'https://app.godcrm.ai' or config.get('space_id') != 7828
        or config.get('worker_id') != EXPECTED_WORKER_ID
    ):
        raise RepairError('worker_scope_mismatch')
    return snapshot


def install_snapshot(snapshot, destination):
    if destination.exists():
        raise RepairError('release_already_exists')
    for relative, data in snapshot.items():
        atomic_write(destination / relative, data)
    if snapshot_package(destination, WORKER_SHA256) != snapshot:
        raise RepairError('installed_package_mismatch')


def download_worker():
    request = urllib.request.Request(WORKER_URL, headers={'Accept': 'application/octet-stream'})
    opener = urllib.request.build_opener(NoRedirect())
    try:
        with opener.open(request, timeout=45) as response:
            data = response.read(MAX_WORKER_BYTES + 1)
    except RepairError:
        raise
    except Exception as exc:
        raise RepairError('worker_download_failed') from exc
    if not data or len(data) > MAX_WORKER_BYTES:
        raise RepairError('worker_size_invalid')
    if not hmac.compare_digest(sha256_bytes(data), WORKER_SHA256):
        raise RepairError('worker_hash_mismatch')
    try:
        compile(data, 'worker.py', 'exec')
    except (SyntaxError, ValueError, TypeError) as exc:
        raise RepairError('worker_syntax_invalid') from exc
    return data


def read_keychain(account):
    result = subprocess.run([
        '/usr/bin/security', 'find-generic-password', '-a', account, '-s', LABEL, '-w',
    ], capture_output=True, text=True, timeout=20)
    if result.returncode != 0:
        raise RepairError('keychain_read_failed')
    token = result.stdout.rstrip('\r\n')
    if not 32 <= len(token) <= 4096 or any(char.isspace() for char in token):
        raise RepairError('keychain_token_invalid')
    return token


def preflight_reason(output):
    reasons = re.findall(r'(?:ERROR|WARNING) ([a-z][a-z0-9_]+)', output)
    return reasons[-1] if reasons else 'preflight_rejected'


def run_preflight(python, root, token, home):
    env = {
        'HOME': str(home),
        'PATH': '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
        'LANG': 'en_US.UTF-8',
        'GODCRM_TOKEN': token,
    }
    try:
        result = subprocess.run([
            python, str(root / 'worker.py'), '--config', str(root / 'config.json'), '--preflight',
        ], cwd=root, env=env, capture_output=True, text=True, timeout=60)
    except subprocess.TimeoutExpired as exc:
        raise RepairError('preflight_timeout') from exc
    if result.returncode != 0:
        raise RepairError(f"preflight_failed_{preflight_reason(result.stderr + chr(10) + result.stdout)}")
    try:
        value = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise RepairError('preflight_response_invalid') from exc
    if (
        not isinstance(value, dict) or value.get('ok') is not True
        or value.get('space_id') != 7828 or value.get('worker_id') != EXPECTED_WORKER_ID
        or not isinstance(value.get('templates'), list) or not value['templates']
    ):
        raise RepairError('preflight_scope_mismatch')
    return {'ok': True, 'space_id': 7828, 'worker_id': EXPECTED_WORKER_ID, 'templates': value['templates']}


def sandbox_version_check(root, config):
    previous = sys.dont_write_bytecode
    sys.dont_write_bytecode = True
    try:
        spec = importlib.util.spec_from_file_location('godcrm_worker_candidate', root / 'worker.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    finally:
        sys.dont_write_bytecode = previous
    with tempfile.TemporaryDirectory(prefix='sandbox-check-', dir=root) as temporary:
        work = Path(temporary)
        (work / 'home').mkdir()
        (work / 'tmp').mkdir()
        blender_path = Path(config['blender_path'])
        blender_app = next((path for path in blender_path.parents if path.suffix == '.app'), blender_path.parent)
        profile = work / 'renderer.sb'
        profile.write_text(module.sandbox_profile(work, root / 'templates', blender_app))
        profile.chmod(0o600)
        result = subprocess.run([
            config['sandbox_exec_path'], '-f', str(profile), str(blender_path), '--version',
        ], env={
            'HOME': str(work / 'home'), 'TMPDIR': str(work / 'tmp'),
            'PATH': '/usr/bin:/bin', 'LANG': 'en_US.UTF-8',
        }, capture_output=True, text=True, timeout=20)
    if result.returncode != 0 or not result.stdout.startswith('Blender 4.4.3'):
        raise RepairError('sandbox_blender_version_failed')


def wrapper_source(root, python, account):
    return f'''#!/bin/sh
umask 077
PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin
export PATH
GODCRM_TOKEN="$(/usr/bin/security find-generic-password -a {shlex.quote(account)} -s {shlex.quote(LABEL)} -w 2>/dev/null)" || {{
    /bin/echo 'KEYCHAIN_TOKEN_UNAVAILABLE' >&2
    exit 1
}}
[ -n "$GODCRM_TOKEN" ] || {{
    /bin/echo 'KEYCHAIN_TOKEN_EMPTY' >&2
    exit 1
}}
export GODCRM_TOKEN
exec {shlex.quote(python)} {shlex.quote(str(root / 'worker.py'))} --config {shlex.quote(str(root / 'config.json'))}
'''


def plist_bytes(home, root, wrapper):
    logs = home / 'Library' / 'Logs' / 'GodCRM'
    logs.mkdir(parents=True, exist_ok=True, mode=0o700)
    return plistlib.dumps({
        'Label': LABEL,
        'ProgramArguments': [str(wrapper)],
        'WorkingDirectory': str(root),
        'RunAtLoad': True,
        'KeepAlive': True,
        'ThrottleInterval': 30,
        'ProcessType': 'Background',
        'EnvironmentVariables': {
            'HOME': str(home),
            'PATH': '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
            'LANG': 'en_US.UTF-8',
        },
        'StandardOutPath': str(logs / 'blender-worker.stdout.log'),
        'StandardErrorPath': str(logs / 'blender-worker.stderr.log'),
    }, sort_keys=True)


def launchctl(*args):
    return subprocess.run(['/bin/launchctl', *args], capture_output=True, text=True, timeout=30)


def unload_agent(uid):
    launchctl('bootout', f'gui/{uid}/{LABEL}')


def assert_worker_stopped(home):
    lock_path = home / '.godcrm-blender-worker' / 'worker.lock'
    lock_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with lock_path.open('a+b') as stream:
        try:
            fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            raise RepairError('manual_worker_still_running') from exc
        fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


def create_backup(app_root, source_snapshot, plist, wrapper):
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    backup = app_root / 'backups' / f'{stamp}-{os.getpid()}'
    for relative, data in source_snapshot.items():
        atomic_write(backup / 'source-package' / relative, data)
    for source, name in ((plist, 'agent.plist'), (wrapper, 'run-worker-launchd.sh')):
        if source.is_file() and not source.is_symlink():
            atomic_write(backup / name, source.read_bytes())
    atomic_write(backup / 'source-sha256.json', (json.dumps({
        relative: sha256_bytes(data) for relative, data in sorted(source_snapshot.items())
    }, indent=2, sort_keys=True) + '\n').encode())
    backup.chmod(0o700)
    return backup


def start_and_verify(uid, plist, stderr_path, stderr_offset):
    result = launchctl('bootstrap', f'gui/{uid}', str(plist))
    if result.returncode != 0:
        raise RepairError('launchd_bootstrap_failed')
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        status = launchctl('print', f'gui/{uid}/{LABEL}')
        if status.returncode == 0 and re.search(r'^\s*state = running\s*$', status.stdout, re.MULTILINE):
            time.sleep(8)
            stable = launchctl('print', f'gui/{uid}/{LABEL}')
            if stable.returncode != 0 or not re.search(r'^\s*state = running\s*$', stable.stdout, re.MULTILINE):
                raise RepairError('launchd_process_unstable')
            if stderr_path.exists():
                with stderr_path.open('rb') as stream:
                    stream.seek(stderr_offset)
                    appended = stream.read(65536).decode('utf-8', errors='replace')
                if re.search(r'Operation not permitted|KEYCHAIN_TOKEN_|Traceback|\bERROR\b', appended):
                    raise RepairError('launchd_worker_error')
            return
        time.sleep(1)
    raise RepairError('launchd_not_running')


def restore_agent(uid, plist, backup):
    unload_agent(uid)
    saved = backup / 'agent.plist'
    if saved.is_file():
        atomic_write(plist, saved.read_bytes())
        launchctl('bootstrap', f'gui/{uid}', str(plist))


def repair():
    if sys.platform != 'darwin':
        raise RepairError('macos_required')
    home = Path.home()
    account = pwd.getpwuid(os.getuid()).pw_name
    if home != EXPECTED_HOME or account != EXPECTED_ACCOUNT:
        raise RepairError('unexpected_macos_account')
    app_root = home / 'Library' / 'Application Support' / 'GodCRM' / 'BlenderWorker'
    plist = home / 'Library' / 'LaunchAgents' / f'{LABEL}.plist'
    if plist.is_symlink() or not plist.is_file():
        raise RepairError('launchd_agent_missing')
    current = Path(plistlib.loads(plist.read_bytes()).get('WorkingDirectory', ''))
    releases = app_root / 'releases'
    if not current.is_absolute() or current.parent != releases or current.resolve() != current:
        raise RepairError('active_release_invalid')
    snapshot = snapshot_package(current, CURRENT_WORKER_SHA256)
    config = json.loads(snapshot['config.json'])
    python = shutil.which('python3')
    if not python or not Path(python).is_absolute():
        raise RepairError('python3_missing')
    for command in ['/usr/bin/security', '/bin/launchctl', '/usr/bin/plutil']:
        if not Path(command).is_file():
            raise RepairError('macos_tool_missing')
    token = read_keychain(account)
    worker_data = download_worker()
    backup = create_backup(app_root, snapshot, plist, current / 'run-worker-launchd.sh')
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    release = releases / f'{stamp}-{os.getpid()}'
    snapshot['worker.py'] = worker_data
    install_snapshot(snapshot, release)
    receipt = run_preflight(python, release, token, home)
    sandbox_version_check(release, config)
    wrapper = release / 'run-worker-launchd.sh'
    atomic_write(wrapper, wrapper_source(release, python, account).encode(), 0o700)
    new_plist = plist_bytes(home, release, wrapper)
    candidate = release / 'agent.plist'
    atomic_write(candidate, new_plist)
    lint = subprocess.run(['/usr/bin/plutil', '-lint', str(candidate)], capture_output=True, text=True, timeout=20)
    if lint.returncode != 0:
        raise RepairError('launchd_plist_invalid')
    stderr_path = home / 'Library' / 'Logs' / 'GodCRM' / 'blender-worker.stderr.log'
    uid = os.getuid()
    agent_changed = False
    try:
        unload_agent(uid)
        assert_worker_stopped(home)
        stderr_offset = stderr_path.stat().st_size if stderr_path.exists() else 0
        atomic_write(plist, new_plist)
        agent_changed = True
        start_and_verify(uid, plist, stderr_path, stderr_offset)
    except Exception:
        if agent_changed:
            restore_agent(uid, plist, backup)
        else:
            launchctl('bootstrap', f'gui/{uid}', str(plist))
        raise
    print(json.dumps(receipt, separators=(',', ':')))
    print(f'KEYCHAIN_OK {LABEL}')
    print(f'PACKAGE_OK {release}')
    print(f'BACKUP_OK {backup}')
    print('SANDBOX_BLENDER_OK Blender 4.4.3')
    print(f'LAUNCHD_RUNNING gui/{uid}/{LABEL}')
    print('REPAIR_OK — sandbox root read fixed; no token re-entry is needed')


def main():
    try:
        repair()
        return 0
    except RepairError as exc:
        print(f'REPAIR_FAILED {exc}', file=sys.stderr)
        return 1
    except Exception:
        print('REPAIR_FAILED unexpected_error', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
