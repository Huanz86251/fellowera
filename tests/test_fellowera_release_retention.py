import argparse
import contextlib
import importlib.util
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).parents[1] / "tools/fellowera-release-retention.py"
SPEC = importlib.util.spec_from_file_location("release_retention", SCRIPT)
retention = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(retention)


class ReleaseRetention(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.scratch = Path(self.temp.name)
        self.deploy = self.scratch / "deploy"
        self.releases = self.deploy / "releases"
        self.releases.mkdir(parents=True)
        self.config = self.scratch / "config"
        self.config.mkdir()
        self.active, self.first, self.second = ("c" * 40, "a" * 40, "b" * 40)
        self.add_release(self.active)
        self.add_release(self.first)
        self.add_release(self.second)
        (self.deploy / "current").symlink_to("releases/" + self.active)
        (self.deploy / ".deploy-lock").touch()
        self.args = argparse.Namespace(active=self.active, batch_size=1, revision=[], reference_root=[],
                                      config_root=[self.config], apply=None, plan_file=None, resume=False)
        self.lock = retention.locked(self.deploy, False)
        self.addCleanup(os.close, self.lock)
        self.references = patch.object(retention, "check_references")
        self.references.start()
        self.addCleanup(self.references.stop)

    def add_release(self, revision):
        release = self.releases / revision
        release.mkdir()
        for folder in ["node_modules", "scripts", "src"]:
            (release / folder).mkdir()
        package = release / "node_modules/pkg"
        package.mkdir()
        (package / "entry.js").write_text("package")
        bin_dir = release / "node_modules/.bin"
        bin_dir.mkdir()
        (bin_dir / "pkg").symlink_to("../pkg/entry.js")
        (release / "node_modules/.package-lock.json").write_text('{"packages":{"node_modules/pkg":{}}}')
        (release / "scripts/main.mjs").write_text("source")
        for filename in ["package.json", "package-lock.json", ".npm-deploy.log"]:
            (release / filename).write_text("{}")
        (release / "source-revision").write_text(revision + "\n")
        (release / ".release-checksum").write_text("1" * 64 + "\n")
        return release

    def capture(self, apply=False):
        data, diagnostics = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(data), contextlib.redirect_stderr(diagnostics):
            retention.execute(self.args, self.deploy, apply, self.lock)
        return data.getvalue(), diagnostics.getvalue()

    def approved_plan(self):
        content, std_err = self.capture()
        plan = json.loads(content)
        self.args.plan_file = self.scratch / "approved.json"
        self.args.plan_file.write_text(content)
        self.args.apply = std_err.split()[-1]
        self.assertEqual(self.args.apply, retention.digest(retention.packed(plan)))
        return plan

    def test_read_only_then_remove_one_batch_with_hardlinked_dependencies(self):
        active_dep = self.releases / self.active / "node_modules/pkg/entry.js"
        old_dep = self.releases / self.first / "node_modules/pkg/entry.js"
        old_dep.unlink()
        os.link(active_dep, old_dep)
        approved = self.approved_plan()
        self.assertEqual(list(approved["releases"]), [self.first])
        self.assertTrue(old_dep.exists())
        result, _ = self.capture(True)
        self.assertEqual(json.loads(result), {"removed": self.first})
        self.assertTrue((self.releases / self.second).is_dir())
        self.assertEqual(active_dep.read_text(), "package")
        self.assertFalse((self.releases / self.first).exists())

    def test_changed_files_and_digest_stop_before_any_deletion(self):
        self.args.batch_size = 2
        self.approved_plan()
        entry = self.releases / self.second / "scripts/main.mjs"
        entry.write_text("different")
        with self.assertRaisesRegex(ValueError, "changed"):
            self.capture(True)
        self.assertTrue((self.releases / self.first).is_dir())
        self.args.apply = "0" * 64
        with self.assertRaisesRegex(ValueError, "digest"):
            self.capture(True)

    def test_resume_approved_subset(self):
        self.approved_plan()
        release = self.releases / self.first
        (release / "src").rmdir()
        self.args.resume = True
        unexpected = release / "own-notes.txt"
        unexpected.touch()
        with self.assertRaisesRegex(ValueError, "remaining content"):
            self.capture(True)
        unexpected.unlink()
        self.capture(True)
        self.capture(True)
        self.assertEqual((self.releases / self.active / "source-revision").read_text().strip(), self.active)

    def test_blocks_odd_layout_mount_link_and_credentials(self):
        current = self.deploy / "current"
        current.unlink()
        current.symlink_to("releases/" + self.first + "/../" + self.active)
        with self.assertRaisesRegex(ValueError, "directly"):
            self.capture()
        current.unlink()
        current.symlink_to("releases/" + self.active)
        old = self.releases / self.first
        extra = old / "random.txt"
        extra.touch()
        with self.assertRaisesRegex(ValueError, "layout"):
            self.capture()
        extra.unlink()
        (old / "node_modules/.env").touch()
        with self.assertRaisesRegex(ValueError, "Unsafe"):
            self.capture()
        (old / "node_modules/.env").unlink()
        (old / "node_modules/unlocked").mkdir()
        with self.assertRaisesRegex(ValueError, "Unlisted"):
            self.capture()
        (old / "node_modules/unlocked").rmdir()
        (old / "node_modules/.bin/escape").symlink_to("../../../../external")
        with self.assertRaisesRegex(ValueError, "symlink"):
            self.capture()
        proc = self.scratch / "proc"
        (proc / "self").mkdir(parents=True)
        (proc / "self/mountinfo").write_text(f"3 1 0:1 / {old}/node_modules rw - tmpfs tmpfs rw\n")
        with self.assertRaisesRegex(ValueError, "Mount point"):
            retention.mounts_clear(proc, [old])

    def test_external_links_and_static_configs(self):
        old = self.releases / self.first
        current = self.deploy / "launcher"
        current.symlink_to(old / "scripts/main.mjs")
        (self.releases / self.active / "node_modules/.bin/old").symlink_to(old / "scripts/main.mjs")
        (self.config / "entry.service").write_text("ExecStart=/bin/run " + str(old / "server"))
        blockers = retention.external_refs([self.deploy, self.config], [self.config], self.releases, [old])
        self.assertEqual(blockers, {"external symlink", "static service configuration", "symlink in another release"})

    def test_process_references_and_exact_active_cwd(self):
        proc = self.scratch / "proc"
        pid = proc / "90"
        (pid / "fd").mkdir(parents=True)
        (pid / "stat").write_text("90 (fixture) S 1")
        old, current = self.releases / self.first, self.releases / self.active
        (pid / "root").symlink_to("/")
        (pid / "cwd").symlink_to(current)
        (pid / "exe").symlink_to("/bin/sh")
        (pid / "maps").touch()
        (pid / "mountinfo").touch()
        (pid / "cmdline").write_bytes(b"node\0")
        self.assertEqual(retention.proc_refs(proc, [old], 90, current), set())
        for entry, data in (("cmdline", b"node\0--source="), ("maps", b"1-2 load "), ("mountinfo", b"9 1 source ")):
            file = pid / entry
            previous = file.read_bytes()
            file.write_bytes(data + os.fsencode(old / "entry.js"))
            self.assertEqual(retention.proc_refs(proc, [old], 90, current), {"process 90"})
            file.write_bytes(previous)
        (pid / "fd/3").symlink_to(old / "entry.js")
        self.assertEqual(retention.proc_refs(proc, [old], 90, current), {"process 90"})
        with self.assertRaisesRegex(ValueError, "cwd"):
            retention.proc_refs(proc, [old], 90, old)

    def test_deployment_lock_contention_refuses_apply(self):
        with self.assertRaises(BlockingIOError):
            retention.locked(self.deploy, True)

    def test_new_runtime_manifest_protects_unlisted_user_file(self):
        old = self.releases / self.first
        (old / ".npm-deploy.log").unlink()
        (old / "tools").mkdir()
        (old / "tools/launch.mjs").write_text("launch")
        (old / ".dependency-projection.json").write_text("{}")
        files = ["package.json", "package-lock.json", "scripts/main.mjs", "tools/launch.mjs",
                 ".dependency-projection.json"]
        (old / "src/main.js").write_text("source")
        files.append("src/main.js")
        (old / ".runtime-files.sha256").write_text("".join(
            f"{retention.digest((old / name).read_bytes())}  {name}\n" for name in files))
        self.capture()
        (old / "scripts/user-note.txt").write_text("user contents")
        with self.assertRaisesRegex(ValueError, "Unlisted runtime"):
            self.capture()


if __name__ == "__main__":
    unittest.main()
