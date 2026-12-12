import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock
import uuid

import remote_attest


class RemoteAttestTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        base = Path(self.temporary.name)
        self.app = base / 'app'
        self.root = base / 'attestor'
        (self.app / 'backend').mkdir(parents=True)
        (self.app / 'dist').mkdir()
        self.root.mkdir()
        self.candidate = 'a' * 40
        self.nonce = str(uuid.uuid4())
        files = {
            'backend/server.js': b'backend',
            'package-lock.json': b'lock',
            'dist/index.html': b'html',
            'dist/index.js': b'asset',
        }
        for name, content in files.items():
            (self.app / name).write_bytes(content)
        (self.root / 'runtime-check.mjs').write_text('')
        manifest = {
            'candidate_sha': self.candidate,
            'asset': 'dist/index.js',
            'files': {name: hashlib.sha256(content).hexdigest() for name, content in files.items()},
        }
        (self.root / 'deployment.json').write_text(json.dumps(manifest))
        for target, value in [('APP', self.app), ('ROOT', self.root)]:
            patcher = mock.patch.object(remote_attest, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = mock.patch.object(remote_attest, 'safe', side_effect=lambda path: path)
        patcher.start()
        self.addCleanup(patcher.stop)
        patcher = mock.patch.dict(os.environ, {'SSH_ORIGINAL_COMMAND': self.nonce})
        patcher.start()
        self.addCleanup(patcher.stop)
        patcher = mock.patch.object(remote_attest.subprocess, 'run')
        self.process = patcher.start()
        self.addCleanup(patcher.stop)
        self.process.return_value = subprocess.CompletedProcess(
            args=[], returncode=0, stdout=b'{"database":"godcrm_test","status":"online"}', stderr=b'')

    def invoke(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            remote_attest.main()
        return json.loads(output.getvalue())

    def test_full_manifest_and_runtime_receipt(self):
        with mock.patch.object(
            remote_attest.concurrent.futures, 'ThreadPoolExecutor',
            wraps=remote_attest.concurrent.futures.ThreadPoolExecutor,
        ) as pool:
            receipt = self.invoke()
        pool.assert_called_once_with(max_workers=4)
        self.assertEqual(receipt['candidate_sha'], self.candidate)
        self.assertEqual(receipt['database'], 'godcrm_test')
        self.assertEqual(receipt['asset_sha256'], hashlib.sha256(b'asset').hexdigest())
        self.assertEqual(receipt['nonce'], self.nonce)

    def test_drift_blocks_runtime_check(self):
        (self.app / 'backend/server.js').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'drift'):
            remote_attest.main()
        self.process.assert_not_called()

    def test_unlisted_deployed_file_blocks_receipt(self):
        (self.app / 'dist/unlisted.js').write_bytes(b'unlisted')
        with self.assertRaisesRegex(ValueError, 'incomplete_coverage'):
            remote_attest.main()
        self.process.assert_not_called()

    def test_wrong_database_blocks_receipt(self):
        self.process.return_value.stdout = b'{"database":"godcrm_prod","status":"online"}'
        with self.assertRaisesRegex(ValueError, 'database'):
            remote_attest.main()


if __name__ == '__main__':
    unittest.main()
