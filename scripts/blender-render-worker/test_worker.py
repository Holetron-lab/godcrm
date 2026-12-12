import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest
from unittest.mock import patch

import worker

ROOT = Path(__file__).parent
TEMPLATE_PATH = ROOT / 'templates' / 'martin_eden_scene08_previz.py'
SHA256 = hashlib.sha256(TEMPLATE_PATH.read_bytes()).hexdigest() if TEMPLATE_PATH.exists() else 'a' * 64


def config(root):
    return {
        'base_url': 'https://app.godcrm.ai',
        'space_id': 7828,
        'table_id': 123456,
        'agent_user_id': 17,
        'worker_id': 'joel-imac-2017',
        'blender_path': '/Applications/Blender.app/Contents/MacOS/Blender',
        'ffmpeg_path': shutil.which('ffmpeg') or '/usr/local/bin/ffmpeg',
        'ffprobe_path': shutil.which('ffprobe') or '/usr/local/bin/ffprobe',
        'sandbox_exec_path': '/usr/bin/sandbox-exec',
        'state_dir': str(root / 'state'),
        'poll_seconds': 5,
        'render_timeout_seconds': 900,
        'max_output_bytes': 100 * 1024 * 1024,
    }


def row(**changes):
    data = {
        'status': 'queued',
        'space_id': 7828,
        'agent_user_id': 17,
        'assigned_worker': 'joel-imac-2017',
        'template_id': 'martin-eden-scene08-previz-v1',
        'template_sha256': SHA256,
        'parameters_json': json.dumps({
            'width': 720,
            'height': 1280,
            'fps': 24,
            'frames': 120,
            'engine': 'BLENDER_EEVEE_NEXT',
        }),
    }
    data.update(changes)
    return {'id': 42, 'table_id': 123456, 'data': data}


class ConfigAndContractTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.config = config(self.root)

    def tearDown(self):
        self.temp.cleanup()

    def write_config(self, **changes):
        value = {**self.config, **changes}
        path = self.root / 'config.json'
        path.write_text(json.dumps(value))
        return path

    def test_config_is_fixed_to_master_a_and_space(self):
        self.assertEqual(worker.load_config(self.write_config())['space_id'], 7828)
        for key, value in [
            ('base_url', 'http://localhost:5000'),
            ('base_url', 'https://crm.hltrn.cc'),
            ('space_id', 11),
            ('worker_id', '../other'),
            ('poll_seconds', True),
            ('max_output_bytes', 101 * 1024 * 1024),
        ]:
            with self.subTest(key=key, value=value), self.assertRaises(worker.WorkerError):
                worker.load_config(self.write_config(**{key: value}))

    def test_manifest_hash_is_checked(self):
        templates = worker.load_templates(ROOT)
        self.assertIn('martin-eden-scene08-previz-v1', templates)
        copied = self.root / 'package'
        shutil.copytree(ROOT, copied)
        script = copied / templates['martin-eden-scene08-previz-v1'].script.relative_to(ROOT)
        script.write_text(script.read_text() + '\n# tampered\n')
        with self.assertRaisesRegex(worker.WorkerError, 'template_hash_mismatch'):
            worker.load_templates(copied)

    def test_job_scope_template_and_parameters_are_strict(self):
        templates = worker.load_templates(ROOT)
        job = worker.validate_job(row(), self.config, templates)
        self.assertEqual(job.row_id, 42)
        self.assertEqual(job.parameters['frames'], 120)
        for changes in [
            {'space_id': 11},
            {'agent_user_id': 18},
            {'assigned_worker': 'other-mac'},
            {'template_id': 'arbitrary-python'},
            {'template_sha256': 'b' * 64},
            {'code': 'import os'},
        ]:
            with self.subTest(changes=changes), self.assertRaises(worker.WorkerError):
                worker.validate_job(row(**changes), self.config, templates)
        for params in [
            {'width': 720, 'height': 1280, 'fps': 24, 'frames': 120, 'engine': 'BLENDER_EEVEE_NEXT', 'output_path': '/tmp/x'},
            {'width': 720, 'height': 1280, 'fps': 24, 'frames': True, 'engine': 'BLENDER_EEVEE_NEXT'},
            {'width': 720, 'height': 1280, 'fps': 24.0, 'frames': 120, 'engine': 'BLENDER_EEVEE_NEXT'},
            {'width': 1920, 'height': 1280, 'fps': 24, 'frames': 120, 'engine': 'BLENDER_EEVEE_NEXT'},
        ]:
            with self.subTest(params=params), self.assertRaises(worker.WorkerError):
                worker.validate_job(row(parameters_json=json.dumps(params)), self.config, templates)
        with self.assertRaises(worker.WorkerError):
            worker.validate_job(row(parameters_json='{"width":720,"width":1920}'), self.config, templates)


class LedgerTests(unittest.TestCase):
    def test_state_and_claim_survive_reopen(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'ledger.sqlite3'
            ledger = worker.Ledger(path)
            ledger.create(42, 'claim-1')
            ledger.set_state(42, 'rendering')
            ledger.set_rendered(42, SHA256)
            ledger.close()
            reopened = worker.Ledger(path)
            record = reopened.get(42)
            self.assertEqual(record['claim_id'], 'claim-1')
            self.assertEqual(record['state'], 'rendered')
            self.assertEqual(record['output_sha256'], SHA256)
            with self.assertRaises(Exception):
                reopened.create(42, 'claim-2')
            reopened.close()


class FakeClient:
    def __init__(self):
        self.templates = worker.load_templates(ROOT)
        self.claims = 0
        self.uploads = 0
        self.completions = 0
        self.download = None
        self.upload_error = None
        self.complete_error = None
        self.row = row()
        self.receipt = {
            'file_id': 'file_test',
            'url': '/uploads/spaces/7828/file_test.mp4',
            'size': 9,
        }

    def verify_scope(self):
        return True

    def claim(self, job, claim_id):
        self.claims += 1
        self.row['data'].update(status='rendering', claim_id=claim_id)

    def upload_result(self, job, claim_id, output_path, output_sha256):
        self.uploads += 1
        if self.upload_error:
            error, self.upload_error = self.upload_error, None
            raise error
        self.download = output_path.read_bytes()
        return dict(self.receipt)

    def verify_result(self, job, receipt, output_sha256):
        if hashlib.sha256(self.download).hexdigest() != output_sha256:
            raise worker.WorkerError('uploaded_hash_mismatch')

    def complete(self, job, claim_id, receipt, output_sha256):
        self.completions += 1
        self.row['data'].update(status='completed', result_url=receipt['url'])
        if self.complete_error:
            raise self.complete_error

    def fail(self, job, claim_id, reason):
        self.row['data'].update(status='failed', error=reason)

    def get_row(self, row_id):
        return self.row

    def cancel(self, job, claim_id):
        self.row['data'].update(status='cancelled')


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.config = config(self.root)
        self.templates = worker.load_templates(ROOT)
        self.job = worker.validate_job(row(), self.config, self.templates)
        self.ledger = worker.Ledger(self.root / 'ledger.sqlite3')
        self.renders = 0

    def tearDown(self):
        self.ledger.close()
        self.temp.cleanup()

    def renderer(self, job, work_dir, cancel_check):
        self.renders += 1
        (work_dir / 'result.mp4').write_bytes(b'fake-mp4!')
        return hashlib.sha256(b'fake-mp4!').hexdigest()

    def test_upload_timeout_does_not_render_again(self):
        client = FakeClient()
        client.upload_error = worker.TransientError('timeout')
        with self.assertRaises(worker.TransientError):
            worker.execute_job(row(), self.config, client, self.ledger, self.renderer)
        self.assertEqual(self.ledger.get(42)['state'], 'rendered')
        result = worker.execute_job(row(), self.config, client, self.ledger, self.renderer)
        self.assertEqual(result['url'], '/uploads/spaces/7828/file_test.mp4')
        self.assertEqual(self.renders, 1)
        self.assertEqual(self.ledger.get(42)['state'], 'completed')

    def test_completion_timeout_reuses_upload_and_render(self):
        client = FakeClient()
        client.complete_error = worker.TransientError('timeout')
        with self.assertRaises(worker.TransientError):
            worker.execute_job(row(), self.config, client, self.ledger, self.renderer)
        self.assertEqual(self.ledger.get(42)['state'], 'uploaded')
        client.complete_error = None
        worker.execute_job(row(), self.config, client, self.ledger, self.renderer)
        self.assertEqual(self.renders, 1)
        self.assertEqual(client.uploads, 1)
        self.assertEqual(client.completions, 2)

    def test_interrupted_render_is_never_retried_automatically(self):
        self.ledger.create(42, 'claim-1')
        self.ledger.set_state(42, 'rendering')
        client = FakeClient()
        with self.assertRaisesRegex(worker.WorkerError, 'render_interrupted'):
            worker.execute_job(row(), self.config, client, self.ledger, self.renderer)
        self.assertEqual(self.renders, 0)
        self.assertEqual(client.row['data']['status'], 'failed')

    def test_hash_mismatch_blocks_completion(self):
        client = FakeClient()
        original = client.verify_result
        def mismatch(job, receipt, output_sha256):
            client.download = b'tampered!'
            original(job, receipt, output_sha256)
        client.verify_result = mismatch
        with self.assertRaisesRegex(worker.WorkerError, 'uploaded_hash_mismatch'):
            worker.execute_job(row(), self.config, client, self.ledger, self.renderer)
        self.assertNotEqual(client.row['data']['status'], 'completed')


class CrmClientTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.config = config(self.root)
        self.templates = worker.load_templates(ROOT)
        self.job = worker.validate_job(row(), self.config, self.templates)
        self.client = worker.CrmClient(self.config, self.templates, 'secret-test-token')

    def tearDown(self):
        self.temp.cleanup()

    def test_agent_and_table_scope_are_live_server_checks(self):
        self.client.json_request = unittest.mock.Mock(side_effect=[
            {'user': {'id': 17}}, [{'table_id': 123456}],
        ])
        self.client.verify_scope()
        for identity, tables, reason in [
            ({'user': {'id': 18}}, [{'table_id': 123456}], 'agent_scope_mismatch'),
            ({'user': {'id': 17}}, [{'table_id': 999}], 'table_scope_mismatch'),
        ]:
            with self.subTest(reason=reason):
                self.client.json_request = unittest.mock.Mock(side_effect=[identity, tables])
                with self.assertRaisesRegex(worker.WorkerError, reason):
                    self.client.verify_scope()

    def test_http_denial_is_not_retried_as_a_network_timeout(self):
        for status, error_type in [(403, worker.WorkerError), (503, worker.TransientError)]:
            with self.subTest(status=status):
                self.client.opener.open = unittest.mock.Mock(side_effect=worker.urllib.error.HTTPError(
                    'https://app.godcrm.ai/api/v3/auth/me', status, 'denied', {}, None,
                ))
                with self.assertRaises(error_type):
                    self.client.request('GET', '/api/v3/auth/me')

    def test_existing_upload_is_recovered_without_another_post(self):
        output = self.root / 'result.mp4'
        output.write_bytes(b'fake-mp4!')
        self.client.json_request = unittest.mock.Mock(return_value={'files': [{
            'id': 'file_test', 'url': '/uploads/spaces/7828/file_test.mp4',
            'size': 9, 'description': 'blender-render:42:claim-1',
        }]})
        self.client.request = unittest.mock.Mock(side_effect=AssertionError('unexpected second upload'))
        receipt = self.client.upload_result(self.job, 'claim-1', output, SHA256)
        self.assertEqual(receipt['file_id'], 'file_test')

    def test_result_url_cannot_leave_the_target_space(self):
        for url in [
            '/uploads/spaces/11/file_test.mp4',
            '/uploads/spaces/7828/../../secret',
            'https://example.com/result.mp4',
        ]:
            with self.subTest(url=url), self.assertRaises(worker.WorkerError):
                self.client.receipt({'id': 'file_test', 'url': url, 'size': 9}, 9)


@unittest.skipUnless(shutil.which('ffmpeg') and shutil.which('ffprobe'), 'ffmpeg tools required')
class VideoValidationTests(unittest.TestCase):
    def test_full_decode_and_pilot_metadata(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            cfg = config(root)
            output = root / 'result.mp4'
            worker.subprocess.run([
                cfg['ffmpeg_path'], '-v', 'error', '-f', 'lavfi', '-i',
                'testsrc2=size=720x1280:rate=24', '-frames:v', '120',
                '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(output),
            ], check=True, timeout=60)
            params = {'width': 720, 'height': 1280, 'fps': 24, 'frames': 120}
            worker.verify_video(output, params, cfg)
            output.write_bytes(b'not an mp4')
            with self.assertRaises(worker.WorkerError):
                worker.verify_video(output, params, cfg)


class RendererCancellationTests(unittest.TestCase):
    def test_sandbox_allows_request_read_but_not_network(self):
        profile = worker.sandbox_profile(
            '/Users/joel/state/jobs/42', ROOT / 'templates', Path('/Applications/Blender.app'),
        )
        self.assertIn('(deny default)', profile)
        self.assertIn('(allow file-read* (subpath "/Users/joel/state/jobs/42"))', profile)
        self.assertEqual(profile.count('(allow file-read-data (literal "/"))'), 1)
        self.assertNotIn('(subpath "/")', profile)
        self.assertIn('(allow file-write* (subpath "/Users/joel/state/jobs/42") (literal "/dev/null"))', profile)
        self.assertNotIn('(allow network', profile)

    def test_cancel_terminates_separate_process(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            cfg = config(root)
            templates = worker.load_templates(ROOT)
            job = worker.validate_job(row(), cfg, templates)
            process = unittest.mock.Mock()
            process.poll.return_value = None
            process.args = []
            with patch.object(worker.subprocess, 'Popen', return_value=process), \
                 patch.object(worker, 'stop_process') as stop, \
                 patch.object(worker.time, 'sleep'):
                renderer = worker.BlenderRenderer(cfg)
                with self.assertRaisesRegex(worker.WorkerError, 'cancelled'):
                    renderer(job, root, lambda: True)
                stop.assert_called_once_with(process)
            command = process.args
            self.assertNotIn('import os', command)
            self.assertIn('--background', command)
            self.assertIn('--factory-startup', command)
            self.assertIn(str(templates[job.template_id].script), command)


class MacHardeningTests(unittest.TestCase):
    def test_sandbox_has_cfprefs_and_iokit_access(self):
        profile = worker.sandbox_profile('/Users/joel/state/jobs/42', ROOT / 'templates', Path('/Applications/Blender.app'))
        for rule in [
            '(ipc-posix-name "apple.cfprefs.daemonv1")',
            '(ipc-posix-name "apple.cfprefs.501v1")',
            'IOSurfaceRootUserClient',
            'AMDRadeonX4000_AMDAccelDevice',
            'AMDRadeonX4000_AMDAccelSharedUserClient',
        ]:
            self.assertIn(rule, profile)

    def test_renderer_creates_preferences_and_tmp_before_popen(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            cfg = config(root)
            job = worker.validate_job(row(), cfg, worker.load_templates(ROOT))
            process = unittest.mock.Mock()
            process.poll.return_value = None
            process.args = []
            with patch.object(worker.subprocess, 'Popen', return_value=process), \
                 patch.object(worker, 'stop_process'), patch.object(worker.time, 'sleep'):
                with self.assertRaisesRegex(worker.WorkerError, 'cancelled'):
                    worker.BlenderRenderer(cfg)(job, root, lambda: True)
            self.assertTrue((root / 'tmp').is_dir())
            plist = (root / 'home' / 'Library' / 'Preferences' / '.GlobalPreferences.plist').read_text()
            self.assertIn('AppleLocale', plist)
            self.assertIn('en_US', plist)

    def test_cpu_limit_matches_mac_render_headroom(self):
        with patch.object(worker.resource, 'setrlimit') as set_limit:
            worker.resource_limits(1500, 1000)()
        self.assertEqual(set_limit.call_args_list[0].args[1], (3001, 3001))

    def test_scene01_frames_and_cycles_are_allowed(self):
        templates = worker.load_templates(ROOT)
        template = templates['martin-eden-scene01-previz-v1']
        params = {'width': 720, 'height': 1280, 'fps': 24, 'frames': 216, 'engine': 'CYCLES'}
        scene = row(template_id='martin-eden-scene01-previz-v1', template_sha256=template.sha256, parameters_json=json.dumps(params))
        job = worker.validate_job(scene, config(Path('/tmp')), templates)
        self.assertEqual(job.parameters['frames'], 216)

    def test_upload_listing_403_falls_back_to_upload(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / 'result.mp4'
            output.write_bytes(b'fake-mp4!')
            client = worker.CrmClient(config(Path(temp)), worker.load_templates(ROOT), 'secret-test-token')
            client.json_request = unittest.mock.Mock(side_effect=worker.WorkerError('http_403'))
            client.request = unittest.mock.Mock(return_value=json.dumps({
                'success': True,
                'data': {'id': 'file_test', 'url': '/uploads/spaces/7828/file_test.mp4', 'size': 9},
            }).encode())
            job = worker.validate_job(row(), client.config, client.templates)
            receipt = client.upload_result(job, 'claim-1', output, SHA256)
            self.assertEqual(receipt['file_id'], 'file_test')
            self.assertEqual(client.request.call_args.args[:2], ('POST', '/api/v3/files/upload'))


class RequeueTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.config = config(self.root)
        self.ledger = worker.Ledger(self.root / 'ledger.sqlite3')

    def tearDown(self):
        self.ledger.close()
        self.temp.cleanup()

    def renderer(self, job, work_dir, cancel_check):
        (work_dir / 'result.mp4').write_bytes(b'fake-mp4!')
        return hashlib.sha256(b'fake-mp4!').hexdigest()

    def test_failed_job_can_be_queued_again_with_progress_logs(self):
        self.ledger.create(42, 'old-claim')
        self.ledger.set_state(42, 'failed')
        client = FakeClient()
        with self.assertLogs(worker.LOG, level='INFO') as logs:
            result = worker.execute_job(row(), self.config, client, self.ledger, self.renderer)
        self.assertEqual(result['file_id'], 'file_test')
        self.assertEqual(client.claims, 1)
        self.assertEqual(self.ledger.get(42)['state'], 'completed')
        for message in ['Взял задание', 'Рендерю задание', 'Загружаю задание', 'Готово задание']:
            self.assertTrue(any(message in line for line in logs.output), message)

    def test_completed_job_is_skipped_with_info_log(self):
        self.ledger.create(42, 'claim-1')
        self.ledger.set_state(42, 'completed')
        client = FakeClient()
        with self.assertLogs(worker.LOG, level='INFO') as logs:
            worker.execute_job(row(), self.config, client, self.ledger, self.renderer)
        self.assertEqual(client.claims, 0)
        self.assertTrue(any('Пропустил задание' in line for line in logs.output))


class TemplateDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.package = self.root / 'package'
        (self.package / 'templates').mkdir(parents=True)
        (self.package / 'manifest.json').write_text('{"version":1,"templates":{}}')
        self.config = config(self.root)
        self.client = worker.CrmClient(self.config, {}, 'secret-test-token')
        self.source = b'VALUE = 1\n'
        self.sha256 = hashlib.sha256(self.source).hexdigest()
        self.url = 'https://app.godcrm.ai/uploads/blender-worker/scene01_v6.py'
        self.client._open = unittest.mock.Mock(return_value=self.source)

    def tearDown(self):
        self.temp.cleanup()

    def delivery_row(self, **changes):
        values = {
            'template_id': 'martin-eden-scene01-illustrative-v6',
            'template_sha256': self.sha256,
            'template_url': self.url,
            **changes,
        }
        return row(**values)

    def test_downloads_verifies_and_reloads_without_restart(self):
        self.client.templates = {}
        worker.prepare_templates(self.delivery_row(), self.config, self.client, self.package)
        template = self.client.templates['martin-eden-scene01-illustrative-v6']
        self.assertEqual(template.sha256, self.sha256)
        self.assertEqual(template.script.read_bytes(), self.source)
        manifest = worker.read_json(self.package / 'manifest.json')
        self.assertEqual(manifest['templates'][template.script.stem.replace('_', '-')]['sha256'], self.sha256)
        self.assertEqual(self.client._open.call_args.args[1], self.url)

    def test_accepts_upload_from_the_current_space(self):
        url = 'https://app.godcrm.ai/uploads/spaces/7828/scene01_v6.py'
        worker.prepare_templates(self.delivery_row(template_url=url), self.config, self.client, self.package)
        self.assertEqual(self.client._open.call_args.args[1], url)
        self.assertIn('martin-eden-scene01-illustrative-v6', self.client.templates)

    def test_rejects_untrusted_url_hash_mismatch_and_out_of_scope_job(self):
        cases = [
            ({'template_url': 'https://example.com/uploads/blender-worker/scene01_v6.py'}, 'template_url_denied'),
            ({'template_url': self.url + '?redirect=1'}, 'template_url_denied'),
            ({'template_url': 42}, 'template_url_denied'),
            ({'template_sha256': '0' * 64}, 'template_hash_mismatch'),
            ({'space_id': 11}, 'job_scope_mismatch'),
        ]
        for changes, reason in cases:
            with self.subTest(reason=reason), self.assertRaisesRegex(worker.WorkerError, reason):
                worker.prepare_templates(self.delivery_row(**changes), self.config, self.client, self.package)
        self.assertEqual(worker.read_json(self.package / 'manifest.json')['templates'], {})
        self.assertEqual(list((self.package / 'templates').iterdir()), [])

    def test_never_overwrites_an_existing_version(self):
        original = b'VALUE = "original"\n'
        template_id = 'martin-eden-scene01-illustrative-v6'
        path = self.package / 'templates' / 'martin_eden_scene01_illustrative_v6.py'
        path.write_bytes(original)
        (self.package / 'manifest.json').write_text(json.dumps({
            'version': 1,
            'templates': {template_id: {
                'path': 'templates/martin_eden_scene01_illustrative_v6.py',
                'sha256': hashlib.sha256(original).hexdigest(),
            }},
        }))
        with self.assertRaisesRegex(worker.WorkerError, 'template_id_conflict'):
            worker.prepare_templates(self.delivery_row(), self.config, self.client, self.package)
        self.assertEqual(path.read_bytes(), original)
        self.client._open.assert_not_called()


if __name__ == '__main__':
    unittest.main()
