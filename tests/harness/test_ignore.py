"""Ask Git which synthetic private paths and public test fixtures can be staged."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest


PROJECT = Path(__file__).resolve().parents[2]


class IgnorePolicy(unittest.TestCase):
    def test_private_files_and_public_controls(self):
        private = {
            ".env", ".env.production", "tenant/.env.local", ".dev.vars", ".dev.vars.preview",
            "tenant/.dev.vars.test", ".local/staged.bin", ".wrangler/state/v3/worker",
            "state/account.sqlite", "state/account.sqlite-wal", "state/account.sqlite3-shm",
            "state/feedback.db-journal", "state/key.p8", "state/fixture.p12", "db/private.sql.gz",
            "private-key.pem", "handoff.md", "nested/team.bundle",
        }
        public = {
            ".env.example", "tests/fixtures/pdf-signing/benchmark-signing-identity.p12",
            "tests/fixtures/pdf-signing/test-signing-root.pem", "tools/feedback.sql", "docs/DEVELOPMENT.md",
        }
        # No actual private files, working index, global Git config or user excludes.
        with tempfile.TemporaryDirectory() as directory:
            env = {"PATH": os.environ["PATH"], "HOME": directory, "GIT_CONFIG_NOSYSTEM": "1"}
            if "SystemRoot" in os.environ:
                env["SystemRoot"] = os.environ["SystemRoot"]
            subprocess.run(["git", "init", "--quiet", "--template="], cwd=directory, env=env, check=True, timeout=10)
            Path(directory, ".gitignore").write_bytes((PROJECT / ".gitignore").read_bytes())
            paths = "\0".join(sorted(private | public)) + "\0"
            output = subprocess.run(
                ["git", "check-ignore", "--no-index", "-z", "--stdin"],
                cwd=directory, env=env, text=True, input=paths, capture_output=True, check=True, timeout=10,
            )
        self.assertEqual(set(output.stdout.rstrip("\0").split("\0")), private)
