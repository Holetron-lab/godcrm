"""Offline policy regression tests; not installed qualification evidence."""
import copy
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import egress
import package
import qualify

HERE = Path(__file__).parent
UNITS = (qualify.UNIT, 'godcrm-staging-browser.service', 'godcrm-staging-browser-reaper.service')


class InfrastructureTests(unittest.TestCase):
    def test_fixed_target_and_all_unit_policies(self):
        self.assertEqual(egress.ADDRESS, '<LEGACY_IP>')
        for unit in UNITS:
            values = dict(line.split('=', 1) for line in (HERE / unit).read_text().splitlines() if '=' in line)
            for key, expected in qualify.POLICY.items():
                if key == 'IPAddressDeny':
                    self.assertEqual(values[key], 'any')
                elif key == 'TimeoutStopUSec':
                    self.assertEqual(values['TimeoutStopSec'], '10')
                else:
                    self.assertEqual(values[key], expected, (unit, key))
        config = (HERE / 'ssh_config.example').read_text()
        self.assertIn('HostName <LEGACY_IP>\n', config)
        self.assertIn('Port 22\n', config)
        self.assertIn('StrictHostKeyChecking yes\n', config)

    def test_old_and_new_ip_literals_are_not_allowed_authorities(self):
        for host in ('<DEV_IP>', '<LEGACY_IP>'):
            with self.assertRaises(ValueError):
                egress.authority(f'CONNECT {host}:443 HTTP/1.1\r\nHost: {host}:443\r\n\r\n'.encode())
        egress.authority(b'CONNECT dev.godcrm.ai:443 HTTP/1.1\r\nHost: dev.godcrm.ai:443\r\n\r\n')

    def service(self, mutations=None, changed_unit=None):
        policies = {unit: {**qualify.POLICY, 'FragmentPath': '/etc/systemd/system/' + unit,
                           'DropInPaths': ''} for unit in UNITS}
        for unit, values in (mutations or {}).items():
            policies[unit].update(values)
        def command(args):
            return '\n'.join(f'{key}={value}' for key, value in policies[args[2]].items()).encode()
        def trusted(path):
            if changed_unit and str(path) == '/etc/systemd/system/' + changed_unit:
                return HERE / 'ssh_config.example'
            return HERE / path.name
        original_read = Path.read_text
        def read(path, *args, **kwargs):
            if str(path) == '/proc/self/cgroup':
                return '0::/system.slice/' + qualify.UNIT + '\n'
            return original_read(path, *args, **kwargs)
        with patch.object(qualify, 'ROOT', HERE), patch.object(qualify, 'command', side_effect=command), \
             patch.object(qualify, 'trusted', side_effect=trusted), patch.object(Path, 'read_text', read), \
             patch.object(os, 'geteuid', return_value=0), patch.dict(os.environ, {'INVOCATION_ID': 'a' * 32}):
            return qualify.installed_service()

    def test_effective_policy_measured_for_worker_and_reaper(self):
        service = self.service()
        self.assertEqual(set(service['peer_policies']), set(UNITS) - {qualify.UNIT})

    def test_address_family_order_preserves_measured_policy(self):
        for unit in UNITS:
            with self.subTest(unit=unit):
                service = self.service({unit: {'RestrictAddressFamilies': 'AF_INET AF_UNIX'}})
                measured = service['policy'] if unit == qualify.UNIT else service['peer_policies'][unit]
                self.assertEqual(measured['RestrictAddressFamilies'], 'AF_INET AF_UNIX')

    def test_address_family_drift_fails_closed_for_every_unit(self):
        for unit in UNITS:
            for value in ('', 'AF_UNIX', 'AF_INET', 'AF_INET AF_UNIX AF_INET6',
                          '~AF_INET AF_UNIX', 'AF_INET AF_UNIX AF_UNIX'):
                with self.subTest(unit=unit, value=value), self.assertRaisesRegex(ValueError, 'unit_confinement'):
                    self.service({unit: {'RestrictAddressFamilies': value}})

    def test_ip_deny_order_preserves_measured_policy(self):
        for unit in UNITS:
            with self.subTest(unit=unit):
                service = self.service({unit: {'IPAddressDeny': '::/0 0.0.0.0/0'}})
                measured = service['policy'] if unit == qualify.UNIT else service['peer_policies'][unit]
                self.assertEqual(measured['IPAddressDeny'], '::/0 0.0.0.0/0')

    def test_ip_deny_drift_fails_closed_for_every_unit(self):
        for unit in UNITS:
            for value in ('', '0.0.0.0/0', '::/0', '::/0 0.0.0.0/0 127.0.0.1/32',
                          '::/0 0.0.0.0/0 0.0.0.0/0'):
                with self.subTest(unit=unit, value=value), self.assertRaisesRegex(ValueError, 'unit_confinement'):
                    self.service({unit: {'IPAddressDeny': value}})

    def test_reaper_policy_drift_and_dropins_fail_closed(self):
        unit = 'godcrm-staging-browser-reaper.service'
        for change in ({'IPAddressAllow': '<DEV_IP>/32'}, {'IPAddressAllow': '0.0.0.0/0'},
                       {'RestrictAddressFamilies': 'AF_UNIX'}, {'DropInPaths': '/tmp/override.conf'}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'unit_confinement'):
                self.service({unit: change})
        with self.assertRaisesRegex(ValueError, 'unit_bytes'):
            self.service(changed_unit=unit)

    def test_worker_effective_policy_drift_fails_closed(self):
        with self.assertRaisesRegex(ValueError, 'unit_confinement'):
            self.service({'godcrm-staging-browser.service': {'IPAddressAllow': '0.0.0.0/0'}})

    def test_reaper_and_ssh_changes_rotate_egress_pin(self):
        with tempfile.TemporaryDirectory(dir=Path.cwd()) as temp:
            root = Path(temp)
            context = root / 'context'; context.mkdir()
            for name in package.FILES:
                source = HERE / name
                (context / name).write_bytes(source.read_bytes() if source.exists() else b'fixture')
            baseline = package.seal(context, 'sha256:' + 'a' * 64, root / 'baseline')
            for index, name in enumerate(('ssh_config.example', 'godcrm-staging-browser-reaper.service')):
                original = (context / name).read_bytes()
                (context / name).write_bytes(original + b'\n# changed\n')
                changed = package.seal(context, 'sha256:' + 'a' * 64, root / str(index))
                self.assertNotEqual(baseline['egress'], changed['egress'])
                self.assertNotEqual(baseline['installation'], changed['installation'])
                (context / name).write_bytes(original)


if __name__ == '__main__':
    unittest.main()
