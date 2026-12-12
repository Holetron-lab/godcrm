"""Exercise the runner's embedded Node and shell code without SSH or a database."""
import json
import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest


SOURCE = Path(os.environ.get("DEV_TEST_SOURCE", Path(__file__).with_name("dev-test.sh"))).read_text()
VALIDATOR = SOURCE.split('else\n  set +e\n  REPORT_PATH="$report" LOG_PATH="$log" node --input-type=module <<\'NODE\'\n', 1)[1].split("\nNODE", 1)[0]
PREFLIGHT = "import './backend/test/env.js';" + SOURCE.split("import './backend/test/env.js';", 1)[1].split("\nNODE", 1)[0]
MARKER = "[dev-test] isolated database: godcrm_test:5434\n"
LOG = MARKER + "[baseline] running vitest (--maxWorkers=1 --testTimeout=5000)\n[baseline] no regressions.\n"


class RunnerEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.report = {
            "numTotalTests": 2,
            "numTotalTestSuites": 3,
            "testResults": [{"assertionResults": [{"status": "passed"}, {"status": "passed"}]}],
        }

    def validate(self, log=LOG):
        report_path, log_path = self.root / "report.json", self.root / "run.log"
        report_path.write_text(json.dumps(self.report))
        log_path.write_text(log)
        return subprocess.run(
            ["node", "--input-type=module"], input=VALIDATOR, text=True, capture_output=True,
            env={**os.environ, "REPORT_PATH": str(report_path), "LOG_PATH": str(log_path)},
        )

    def test_nested_suites_do_not_equal_file_count(self):
        result = self.validate()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_incomplete_assertions_are_rejected(self):
        self.report["testResults"][0]["assertionResults"].pop()
        self.assertNotEqual(self.validate().returncode, 0)

    def test_empty_files_are_rejected(self):
        self.report["testResults"] = []
        self.assertNotEqual(self.validate().returncode, 0)

    def test_missing_isolation_is_rejected(self):
        self.assertNotEqual(self.validate(LOG.replace(MARKER, "")).returncode, 0)

    def test_nonserial_or_unfinished_log_is_rejected(self):
        for log in (LOG.replace("maxWorkers=1", "maxWorkers=2"), LOG.replace("[baseline] no regressions.", "")):
            with self.subTest(log=log):
                self.assertNotEqual(self.validate(log).returncode, 0)

    def preflight(self, database="godcrm_test", port="5434"):
        code = PREFLIGHT.replace("import './backend/test/env.js';", "").replace(
            "import pg from 'pg';",
            "const pg = { Client: class { async connect() {} async end() {} "
            "async query() { return { rows: [{ db: process.env.FIXTURE_DB, port: process.env.FIXTURE_PORT }] }; } } };",
        )
        return subprocess.run(
            ["node", "--input-type=module"], input=code, text=True, capture_output=True,
            env={**os.environ, "G9_LOG_PATH": str(self.root / "preflight.log"), "FIXTURE_DB": database, "FIXTURE_PORT": port},
        )

    def test_verified_identity_is_persisted(self):
        result = self.preflight()
        self.assertEqual(result.returncode, 0, result.stderr)
        path = self.root / "preflight.log"
        self.assertTrue(path.exists(), "preflight must persist evidence for final validation")
        self.assertEqual(path.read_text(), MARKER)
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)

    def test_wrong_database_or_port_never_creates_evidence(self):
        for database, port in (("godcrm_prod", "5434"), ("godcrm_test", "5432")):
            with self.subTest(database=database, port=port):
                self.assertNotEqual(self.preflight(database, port).returncode, 0)
                self.assertFalse((self.root / "preflight.log").exists())

    def memory(self, meminfo, phase="install"):
        embedded = SOURCE.split("check_memory() {\n", 1)[1]
        code = "import fs from 'node:fs';" + embedded.split("import fs from 'node:fs';", 1)[1].split("\nNODE", 1)[0]
        code = code.replace("'/proc/meminfo'", "process.env.FIXTURE_MEMINFO")
        path = self.root / "meminfo"
        path.write_text(meminfo)
        return subprocess.run(
            ["node", "--input-type=module"], input=code, text=True, capture_output=True,
            env={**os.environ, "FIXTURE_MEMINFO": str(path), "MEMORY_PHASE": phase},
        )

    def test_memory_probe_admits_the_exact_minimum(self):
        result = self.memory("MemAvailable: 4194304 kB\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("install: 4096 MiB available (minimum 4096 MiB)", result.stdout)

    def test_memory_probe_refuses_low_or_unknown_memory(self):
        low = self.memory("MemAvailable: 1048576 kB\n", "test")
        self.assertEqual(low.returncode, 75)
        self.assertIn("test: insufficient memory: 1024 MiB available, 4096 MiB required", low.stderr)
        self.assertNotEqual(self.memory("MemFree: 8388608 kB\n").returncode, 0)

    def test_install_and_tests_share_the_lock_and_memory_preflights(self):
        locked = SOURCE.split("flock -n -E 75 9", 1)[1].split("\nREMOTE", 1)[0]
        install = locked.index('npm --prefix "$run_dir" ci --include=dev --no-audit --no-fund')
        self.assertLess(locked.index("check_memory install"), install)
        self.assertLess(install, locked.index("check_memory test"))
        self.assertLess(SOURCE.index("exec 9>/tmp/godcrm-test.lock"), SOURCE.index("flock -n -E 75 9"))

    def test_remote_runner_detaches_from_the_caller(self):
        launch = next(line for line in SOURCE.splitlines() if "nohup setsid --wait bash" in line)
        self.assertIn("'$remote_status'", launch)
        self.assertIn("> '$remote_console' 2>&1 < /dev/null", launch)
        self.assertNotIn("ssh dev72 \"printf '%s\\n' '$status' > '$remote_status'\"", SOURCE)
        self.assertLess(SOURCE.index("trap finalize EXIT"), SOURCE.index("printf '[dev-test] validation: PASS"))

    def test_remote_finalizer_persists_success_failure_and_hangup(self):
        finalizer = "finalize() {" + SOURCE.split("finalize() {", 1)[1].split("exec 9>", 1)[0]
        for action, expected in (("exit 0", "0\n"), ("exit 7", "7\n"), ("kill -HUP $$", "129\n")):
            with self.subTest(action=action):
                status_path = self.root / "exit-code"
                code = (
                    "set -euo pipefail\numask 077\n"
                    f"status_file={shlex.quote(str(status_path))}\ntmp_dir=\n"
                    + finalizer + "\n" + action + "\n"
                )
                subprocess.run(["bash", "-c", code], text=True, capture_output=True, check=False)
                self.assertEqual(status_path.read_text(), expected)
                self.assertEqual(status_path.stat().st_mode & 0o777, 0o600)
                status_path.unlink()

    def test_test_output_preserves_identity_and_failure_status(self):
        log_path = self.root / "run.log"
        log_path.write_text(MARKER)
        pipeline = next(line for line in SOURCE.splitlines() if line.startswith('TMPDIR="$tmp_dir"'))
        code = (
            "npm() { printf 'test output\\n'; return 7; }\n"
            f"log={shlex.quote(str(log_path))}\ntmp_dir={shlex.quote(str(self.root))}\nargs=()\n"
            + pipeline + '\nexit "${PIPESTATUS[0]}"\n'
        )
        result = subprocess.run(["bash", "-c", code], text=True, capture_output=True)
        self.assertEqual(result.returncode, 7)
        self.assertEqual(log_path.read_text(), MARKER + "test output\n")


if __name__ == "__main__":
    unittest.main()
