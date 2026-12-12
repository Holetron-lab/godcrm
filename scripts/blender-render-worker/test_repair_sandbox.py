import hashlib
import json
from pathlib import Path
import plistlib
import subprocess
import tempfile
import unittest
from unittest import mock

import repair_sandbox as repair

ROOT = Path(__file__).parent


class RepairSandboxTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name) / 'release'
        self.root.mkdir()
        (self.root / 'templates').mkdir()
        self.worker = b'print("worker")\n'
        (self.root / 'worker.py').write_bytes(self.worker)
        self.config = {
            'base_url': 'https://app.godcrm.ai',
            'space_id': 7828,
            'worker_id': 'joel-imac-2017',
            'blender_path': '/Applications/Blender.app/Contents/MacOS/Blender',
            'sandbox_exec_path': '/usr/bin/sandbox-exec',
        }
        (self.root / 'config.json').write_text(json.dumps(self.config))
        (self.root / 'manifest.json').write_text('{"version":1,"templates":{}}\n')
        (self.root / 'templates' / 'scene.py').write_text('print("scene")\n')
        self.worker_hash = mock.patch.object(repair, 'WORKER_SHA256', repair.sha256_bytes(self.worker))
        self.worker_hash.start()

    def tearDown(self):
        self.worker_hash.stop()
        self.temporary.cleanup()

    def test_snapshot_and_install_preserve_package_and_scope(self):
        snapshot = repair.snapshot_package(self.root, repair.sha256_bytes(self.worker))
        destination = Path(self.temporary.name) / 'candidate'
        repair.install_snapshot(snapshot, destination)
        self.assertEqual(repair.snapshot_package(destination, repair.WORKER_SHA256), snapshot)
        self.assertEqual((destination / 'config.json').read_bytes(), snapshot['config.json'])
        self.assertEqual((destination / 'templates' / 'scene.py').read_bytes(), b'print("scene")\n')

    def test_snapshot_rejects_unexpected_worker_and_scope(self):
        with self.assertRaisesRegex(repair.RepairError, 'worker_hash_mismatch'):
            repair.snapshot_package(self.root, '0' * 64)
        self.config['space_id'] = 11
        (self.root / 'config.json').write_text(json.dumps(self.config))
        with self.assertRaisesRegex(repair.RepairError, 'worker_scope_mismatch'):
            repair.snapshot_package(self.root, repair.sha256_bytes(self.worker))

    def test_download_requires_pinned_hash_and_valid_syntax(self):
        response = mock.MagicMock()
        response.__enter__.return_value.read.return_value = self.worker
        opener = mock.MagicMock()
        opener.open.return_value = response
        with mock.patch.object(repair.urllib.request, 'build_opener', return_value=opener):
            self.assertEqual(repair.download_worker(), self.worker)
        with mock.patch.object(repair, 'WORKER_SHA256', '0' * 64), \
             mock.patch.object(repair.urllib.request, 'build_opener', return_value=opener):
            with self.assertRaisesRegex(repair.RepairError, 'worker_hash_mismatch'):
                repair.download_worker()

    def test_wrapper_reads_keychain_without_embedding_token(self):
        source = repair.wrapper_source(self.root, '/usr/local/bin/python3', 'a69')
        self.assertIn('find-generic-password', source)
        self.assertIn(str(self.root / 'worker.py'), source)
        self.assertNotIn('GODCRM_TOKEN="ey', source)

    def test_plist_keeps_launchd_in_application_support(self):
        home = Path(self.temporary.name) / 'home'
        value = plistlib.loads(repair.plist_bytes(home, self.root, self.root / 'run-worker-launchd.sh'))
        self.assertEqual(value['WorkingDirectory'], str(self.root))
        self.assertTrue(value['KeepAlive'])
        self.assertNotIn('Downloads', value['WorkingDirectory'])

    def test_backup_contains_package_and_previous_agent(self):
        app_root = Path(self.temporary.name) / 'app'
        plist = Path(self.temporary.name) / 'agent.plist'
        wrapper = self.root / 'run-worker-launchd.sh'
        plist.write_bytes(b'old plist')
        wrapper.write_bytes(b'old wrapper')
        snapshot = repair.snapshot_package(self.root, repair.sha256_bytes(self.worker))
        backup = repair.create_backup(app_root, snapshot, plist, wrapper)
        self.assertEqual((backup / 'source-package' / 'manifest.json').read_bytes(), snapshot['manifest.json'])
        self.assertEqual((backup / 'agent.plist').read_bytes(), b'old plist')
        self.assertEqual((backup / 'run-worker-launchd.sh').read_bytes(), b'old wrapper')

    def test_real_generator_produces_working_root_rule_for_version_check(self):
        (self.root / 'worker.py').write_bytes((ROOT / 'worker.py').read_bytes())
        observed = {}

        def version(command, **kwargs):
            observed['profile'] = Path(command[2]).read_text()
            return subprocess.CompletedProcess(command, 0, stdout='Blender 4.4.3\n', stderr='')

        with mock.patch.object(repair.subprocess, 'run', side_effect=version):
            repair.sandbox_version_check(self.root, self.config)
        self.assertEqual(observed['profile'].count('(allow file-read-data (literal "/"))'), 1)
        self.assertIn('(deny default)', observed['profile'])
        self.assertNotIn('(allow network', observed['profile'])

    def test_version_check_rejects_sandbox_abort(self):
        (self.root / 'worker.py').write_bytes((ROOT / 'worker.py').read_bytes())
        aborted = subprocess.CompletedProcess([], 134, stdout='', stderr='Abort trap: 6\n')
        with mock.patch.object(repair.subprocess, 'run', return_value=aborted):
            with self.assertRaisesRegex(repair.RepairError, 'sandbox_blender_version_failed'):
                repair.sandbox_version_check(self.root, self.config)

    def test_start_rejects_new_launchd_error(self):
        stderr = Path(self.temporary.name) / 'stderr.log'
        stderr.write_text('Operation not permitted\n')
        running = subprocess.CompletedProcess([], 0, stdout='state = running\n', stderr='')
        calls = [subprocess.CompletedProcess([], 0), running, running]
        with mock.patch.object(repair, 'launchctl', side_effect=calls), mock.patch.object(repair.time, 'sleep'):
            with self.assertRaisesRegex(repair.RepairError, 'launchd_worker_error'):
                repair.start_and_verify(501, self.root / 'agent.plist', stderr, 0)


if __name__ == '__main__':
    unittest.main()
