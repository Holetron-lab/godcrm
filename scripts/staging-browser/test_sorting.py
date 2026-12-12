import copy
import json
from pathlib import Path
import socket
import tempfile
import time
import unittest
from unittest.mock import patch

from core import canonical
from ledger import Ledger
import runtime
import worker
from core import artifact, request, staging_session
from test_worker import KEY, body, envelope


class SortingContractTests(unittest.TestCase):
    def writable_run(self):
        value = body()
        value['suite_id'] = 'table-sorting-v1'
        value['writes'] = True
        return value

    def writable_session(self):
        return {
            'origin': 'https://dev.godcrm.ai', 'database': 'godcrm_test',
            'expires_at': int(time.time() * 1000) + 300000, 'read_only': False,
            'storageState': {'cookies': [{'name': 'access_token', 'value': 'fixture', 'domain': 'dev.godcrm.ai',
                                         'path': '/', 'secure': True, 'httpOnly': True, 'sameSite': 'Lax'}],
                             'origins': []},
        }

    def test_only_sorting_suite_can_write(self):
        value = self.writable_run()
        self.assertEqual(request(envelope(value), KEY), value)
        for suite, writes in [('axe-v1', True), ('table-sorting-v1', False)]:
            changed = self.writable_run(); changed['suite_id'] = suite; changed['writes'] = writes
            with self.subTest(suite=suite, writes=writes), self.assertRaises(ValueError):
                request(envelope(changed), KEY)

    def test_writable_session_is_separate_and_covers_cleanup_window(self):
        value = self.writable_session()
        until = int(time.time() * 1000) + 100000
        self.assertEqual(staging_session(value, until, writes=True), value)
        read_only = copy.deepcopy(value); read_only['read_only'] = True
        with self.assertRaises(ValueError): staging_session(read_only, writes=True)
        with self.assertRaises(ValueError): staging_session(value, writes=False)
        with self.assertRaises(ValueError): staging_session(value, value['expires_at'] + 1, writes=True)
        expired = copy.deepcopy(value); expired['expires_at'] = int(time.time() * 1000) - 1000
        with self.assertRaises(ValueError): staging_session(expired, expired['expires_at'] - 1000, writes=True)

    def test_sorting_artifact_is_typed(self):
        value = {
            'kind': 'table_sorting',
            'checks': [{'target': 'table', 'rule': 'sorting', 'passed': True, 'count': 8}],
            'trace': [{'action': 'save_sorting', 'start_ms': 0, 'duration_ms': 1},
                      {'action': 'readback_sorting', 'start_ms': 1, 'duration_ms': 1},
                      {'action': 'retry_sorting', 'start_ms': 2, 'duration_ms': 1}],
        }
        self.assertEqual(artifact(value), value)
        with self.assertRaises(ValueError): artifact({**value, 'fixture': {'table_id': 1}})


class SortingFixtureTests(unittest.TestCase):
    def setUp(self):
        self.body = SortingContractTests().writable_run()
        self.session = SortingContractTests().writable_session()
        self.config = {'project_id': 42}
        self.tables = {}
        self.rows = []
        self.calls = []

    def transport(self, method, path, payload, session):
        self.calls.append((method, path, payload))
        self.assertEqual(session, self.session)
        if method == 'POST' and path == '/tables':
            table_id = 7
            self.tables[table_id] = {'id': table_id, 'project_id': 42, 'name': payload['name'], 'is_system': False}
            return {'table': self.tables[table_id], 'columns': [
                {'id': 6, 'column_name': 'name'}, {'id': 8, 'column_name': 'status'}]}
        if method == 'POST' and path == '/tables/7/rows':
            self.rows.append(payload)
            return {'id': len(self.rows)}
        if method == 'GET' and path == '/tables?project_id=42':
            return list(self.tables.values())
        if method == 'DELETE' and path == '/tables/7':
            self.tables.pop(7, None)
            return {}
        raise AssertionError((method, path))

    def test_create_is_deterministic_and_cleanup_is_idempotent(self):
        from fixtures import cleanup, create
        created = create(self.body, self.session, self.config, self.transport)
        self.assertEqual(created, {'table_id': 7, 'column_id': 8})
        self.assertEqual(self.calls[0][2]['importId'], self.body['run_id'])
        self.assertEqual(len(self.rows), 3)
        cleanup(self.body, self.session, self.config, self.transport)
        cleanup(self.body, self.session, self.config, self.transport)
        self.assertEqual(self.tables, {})
        self.assertEqual(len([call for call in self.calls if call[0] == 'DELETE']), 1)

    def test_cleanup_recovers_create_whose_response_was_lost(self):
        from fixtures import cleanup, fixture_name
        name = fixture_name(self.body)
        self.tables[9] = {'id': 9, 'project_id': 42, 'name': name, 'is_system': False}
        with self.assertRaises(AssertionError):
            cleanup(self.body, self.session, self.config, self.transport)
        self.calls.clear()
        original = self.transport
        def delete_nine(method, path, payload, session):
            if method == 'DELETE' and path == '/tables/9':
                self.tables.pop(9, None)
                return {}
            return original(method, path, payload, session)
        cleanup(self.body, self.session, self.config, delete_nine)
        self.assertEqual(self.tables, {})


class SortingLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path.cwd())
        self.root = Path(self.temp.name)
        self.body = SortingContractTests().writable_run()
        self.ledger = Ledger(self.root / 'ledger.sqlite')
        self.ledger.register(self.body)

    def tearDown(self):
        self.ledger.db.close()
        self.temp.cleanup()

    def test_remote_fixture_cleanup_is_required_before_cleaned(self):
        with patch.object(runtime, 'RUN', self.root), patch.object(runtime, 'STATE', self.root), \
             patch.object(runtime, 'command', return_value=b''), patch.object(runtime, 'fixture_cleanup') as remote:
            self.assertTrue(runtime.cleanup(self.body, self.ledger)['cleaned'])
            remote.assert_called_once_with(self.body)
        self.assertEqual(self.ledger.get(self.body['run_id'], self.body['worker_id'])[1], 'cleaned')

    def test_failed_remote_cleanup_stays_pending(self):
        with patch.object(runtime, 'RUN', self.root), patch.object(runtime, 'STATE', self.root), \
             patch.object(runtime, 'command', return_value=b''), \
             patch.object(runtime, 'fixture_cleanup', side_effect=ValueError('offline')):
            with self.assertRaises(ValueError): runtime.cleanup(self.body, self.ledger)
        self.assertEqual(self.ledger.get(self.body['run_id'], self.body['worker_id'])[1], 'cleaning')

    def test_worker_uses_separate_write_session_and_server_fixture(self):
        self.ledger.db.execute('DELETE FROM runs')
        run = self.root / 'run'; run.mkdir()
        etc = self.root / 'etc'; etc.mkdir()
        session = SortingContractTests().writable_session()
        (etc / 'staging-write-session.json').write_bytes(canonical(session))
        (etc / 'staging-write-session.json').chmod(0o600)
        value = {'kind': 'table_sorting', 'checks': [{'target': 'table', 'rule': 'sorting', 'passed': True}], 'trace': []}
        client, peer = socket.socketpair()
        try:
            with patch.object(worker, 'RUN', run), patch.object(worker, 'ETC', etc), \
                 patch.object(worker, 'STATE', self.root), patch.object(runtime, 'STATE', self.root), \
                 patch.object(runtime, 'ETC', etc), \
                 patch.object(worker, 'fixture_create', return_value={'table_id': 7, 'column_id': 8}) as create, \
                 patch.object(worker, 'Egress'), patch.object(worker, 'execute', return_value=value), \
                 patch.object(worker, 'cleanup') as cleaned:
                result = worker.execute_run(self.body, self.ledger, client, lambda b, l: None)
            self.assertTrue(result['report']['passed'])
            create.assert_called_once()
            cleaned.assert_called_once_with(self.body, self.ledger)
            mounted = json.loads((run / self.body['run_id'] / 'session.json').read_text())
            self.assertEqual(mounted['fixture'], {'table_id': 7, 'column_id': 8})
            self.assertFalse(mounted['read_only'])
        finally:
            client.close(); peer.close()


if __name__ == '__main__':
    unittest.main()
