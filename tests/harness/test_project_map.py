"""Exercise project-map integrity and failed-run evidence with isolated synthetic projects."""
from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

PROJECT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("local_project_map", PROJECT / "tools/project_map.py")
MAP = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MAP)


class ProjectMapTests(unittest.TestCase):
    """Keep generated fixtures on D: inside the project's ignored test workspace."""

    def setUp(self):
        """Create a minimal valid project with one real unittest and explicit ownership."""
        temporary_parent = PROJECT / ".local/harness-tests"
        temporary_parent.mkdir(parents=True, exist_ok=True)
        self.temporary = tempfile.TemporaryDirectory(prefix="project-map-", dir=temporary_parent)
        self.root = Path(self.temporary.name)
        self.write("src/feature.py", '"""A tiny test feature."""\nVALUE = 3\n')
        self.write("tests/test_feature.py", 'import unittest\nclass FeatureTest(unittest.TestCase):\n    def test_value(self):\n        self.assertEqual(1 + 2, 3)\n')
        self.registry = {"schema_version": 1, "source_roots": ["src"], "modules": [{"id": "feature", "paths": ["src/**"], "allowed_dependencies": []}], "capabilities": [{"id": "feature.value", "module": "feature", "title": "Value", "summary": "Synthetic feature", "state": "implemented", "files": ["src/feature.py"], "tests": ["tests/test_feature.py"], "depends_on": [], "checks": ["feature.test"], "platforms": {"android": {"state": "partial"}}}]}
        self.checks = {"schema_version": 1, "checks": [{"id": "feature.test", "capabilities": ["feature.value"], "command": ["python", "-m", "unittest", "discover", "-s", "tests", "-v"], "scope": "Synthetic arithmetic fixture only", "environment": "isolated Python stdlib", "kind": "unit", "inputs": ["src/**/*.py", "tests/**/*.py"], "result_parser": "unittest", "minimum_tests": 1}]}
        self.save()

    def tearDown(self):
        """Remove only the verified temporary project created by this test."""
        self.assertTrue(self.root.resolve().is_relative_to((PROJECT / ".local/harness-tests").resolve()))
        self.temporary.cleanup()

    def write(self, name, value):
        """Write a synthetic fixture below this test's owned root."""
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value, encoding="utf-8")

    def save(self):
        """Persist this test's complete canonical registries."""
        self.write("harness/capabilities.json", json.dumps(self.registry))
        self.write("harness/checks.json", json.dumps(self.checks))

    def test_new_suite_must_be_selected_by_a_command(self):
        """An inputs glob or the presence of a discovery command alone is insufficient."""
        name = "tests/latex/example.node.mjs"
        self.write(name, "import 'node:test'\n")
        check = self.checks["checks"][0]
        check["inputs"].append(name)
        self.assertIn(f"No check command selects test: {name}", MAP.validate(self.root, self.registry, self.checks))
        self.assertEqual(MAP.missing_test_commands(self.root, {"example": {"command": ["node", "--test", name, "tests/test_feature.py"]}}), [])

    def test_valid_registry_and_nested_source_glob(self):
        """A valid project owns every source and expands zero-directory double stars."""
        self.assertEqual(MAP.validate(self.root, self.registry, self.checks), [])
        self.assertEqual(MAP.expand(self.root, ["src/**/*.py"]), ["src/feature.py"])

    def test_paths_reject_traversal_drives_unc_ads_and_aliases(self):
        """Reject dangerous path forms even before a file exists."""
        for path in ["../secret", "src/../secret", "C:/secret", "//server/share", "src/file:stream", "src\\file.py", "./src/feature.py", "src//feature.py", "/tmp/file"]:
            with self.subTest(path=path), self.assertRaises(ValueError):
                MAP.safe_path(self.root, path)

    def test_symlink_escape_is_rejected(self):
        """An existing directory link cannot redirect output outside the fixture root."""
        external = self.root.parent / (self.root.name + "-external")
        external.mkdir()
        link = self.root / "escape"
        try:
            os.symlink(external, link, target_is_directory=True)
        except OSError:
            # Windows junctions do not need symlink privileges.
            import subprocess
            completed = subprocess.run(["cmd", "/c", "mklink", "/J", str(link), str(external)], capture_output=True)
            self.assertEqual(completed.returncode, 0, completed.stderr)
        try:
            with self.assertRaises(ValueError):
                MAP.safe_path(self.root, "escape/output.txt")
        finally:
            if link.is_symlink():
                link.unlink()
            else:
                os.rmdir(link)
            external.rmdir()

    def test_unknown_and_duplicate_source_ownership_fail(self):
        """New unregistered source and duplicate module globs are separate failures."""
        self.write("src/new.py", "pass\n")
        self.assertTrue(any("no capability registers" in error for error in MAP.validate(self.root, self.registry, self.checks)))
        self.registry["modules"].append({"id": "other", "paths": ["src/**"], "allowed_dependencies": []})
        self.assertTrue(any("expected one module owner" in error for error in MAP.validate(self.root, self.registry, self.checks)))

    def test_dependencies_reject_cycle_and_unknown_id(self):
        """Capability closure rejects both cycles and dangling references."""
        cap = self.registry["capabilities"][0]
        cap["depends_on"] = [cap["id"]]
        self.assertTrue(any("cycle" in error for error in MAP.validate(self.root, self.registry, self.checks)))
        cap["depends_on"] = ["missing.capability"]
        self.assertTrue(any("Unknown capability" in error for error in MAP.validate(self.root, self.registry, self.checks)))

    def test_explicit_and_static_module_dependencies_are_checked(self):
        """Registered source cannot import an undeclared local module."""
        self.write("src/feature.py", "import other\n")
        self.write("other.py", "VALUE = 3\n")
        self.registry["source_roots"].append("other.py")
        # A directory root ensures this source is scanned, with disjoint module paths.
        self.write("src/shared/helper.py", "VALUE = 3\n")
        self.registry["modules"][0]["paths"] = ["src/feature.py"]
        self.registry["modules"].append({"id": "shared", "paths": ["src/shared/**"], "allowed_dependencies": []})
        self.registry["capabilities"].append({"id": "shared.helper", "module": "shared", "state": "implemented", "files": ["src/shared/helper.py"], "checks": [], "depends_on": []})
        self.write("src/feature.py", "from shared import helper\n")
        self.registry["capabilities"][0]["depends_on"] = ["shared.helper"]
        self.assertTrue(any("disallowed module dependency" in error for error in MAP.validate(self.root, self.registry, self.checks)))

    def test_check_registration_must_be_reciprocal(self):
        """A check cannot claim a capability that does not list that check."""
        self.registry["capabilities"][0]["checks"] = []
        self.assertTrue(any("not reciprocal" in error for error in MAP.validate(self.root, self.registry, self.checks)))

    def test_static_import_requires_capability_dependency(self):
        """Allowed module imports must still declare the capability edge used by fingerprints and impact."""
        self.write("src/shared.py", "VALUE = 3\n")
        self.write("src/feature.py", "from shared import VALUE\n")
        self.registry["capabilities"].append({"id": "feature.shared", "module": "feature", "state": "implemented", "files": ["src/shared.py"], "depends_on": [], "checks": []})
        self.checks["checks"][0]["inputs"] = ["src/feature.py", "tests/**/*.py"]
        self.save()
        with self.assertRaisesRegex(ValueError, "static import dependency not registered"):
            MAP.run_check(self.root, "feature.test")
        self.registry["capabilities"][0]["depends_on"] = ["feature.shared"]
        self.save()
        self.assertTrue(MAP.run_check(self.root, "feature.test")["passed"])
        self.write("src/shared.py", "VALUE = 9999\n")
        self.assertEqual(MAP.evidence(self.root, self.registry, self.checks, "feature.test")["status"], "stale")
        self.assertIn("feature.test", MAP.impact(self.registry, "feature.shared")["checks"])

    def test_kotlin_extension_receivers_are_not_duplicate_type_owners(self):
        """Importing a repository must not manufacture a dependency on its UI extensions."""
        self.write("src/Repository.kt", "package fixture\nclass Repository\n")
        self.write("src/Ui.kt", "package fixture\nfun Repository.loadReader() = Unit\nval Repository.label get() = 1\nfun <T> List<T>.firstAvailable() = first()\n")
        self.write("src/Consumer.kt", "package consumer\nimport fixture.Repository\n")
        names = ["src/Repository.kt", "src/Ui.kt", "src/Consumer.kt"]
        self.assertEqual(MAP.static_import_edges(self.root, names), [("src/Consumer.kt", "src/Repository.kt")])
        self.write("src/Consumer.kt", "package consumer\nimport fixture.loadReader\nimport fixture.label\nimport fixture.firstAvailable\n")
        self.assertEqual(MAP.static_import_edges(self.root, names), [("src/Consumer.kt", "src/Ui.kt")])

    def test_empty_and_generated_inputs_fail(self):
        """Missing globs and generated directories cannot produce source evidence."""
        for pattern in ["src/missing*.py", ".local/output.json", "apps/build/*.apk"]:
            with self.subTest(pattern=pattern), self.assertRaises(ValueError):
                MAP.expand(self.root, [pattern])

    def test_verified_is_not_a_manually_declared_state(self):
        """The registry cannot claim acceptance without scoped runtime evidence."""
        self.registry["capabilities"][0]["state"] = "verified"
        self.assertTrue(any("invalid declared state" in error for error in MAP.validate(self.root, self.registry, self.checks)))

    def test_real_check_records_evidence_without_mutating_registry(self):
        """A real stdlib test creates current scoped evidence while preserving declared facts."""
        before = (self.root / "harness/capabilities.json").read_bytes()
        receipt = MAP.run_check(self.root, "feature.test")
        self.assertTrue(receipt["passed"], receipt)
        self.assertEqual(receipt["counts"]["tests"], 1)
        self.assertEqual(MAP.evidence(self.root, self.registry, self.checks, "feature.test")["status"], "passed")
        self.assertEqual(before, (self.root / "harness/capabilities.json").read_bytes())

    def test_source_change_expires_prior_evidence(self):
        """Changing a covered dependency changes the current input fingerprint."""
        self.assertTrue(MAP.run_check(self.root, "feature.test")["passed"])
        self.write("src/feature.py", "VALUE = 4\n")
        self.assertEqual(MAP.evidence(self.root, self.registry, self.checks, "feature.test")["status"], "stale")

    def test_declared_execution_settings_expire_receipt(self):
        self.checks["checks"][0]["environment_inputs"] = ["STRATA_SITE_URL"]
        self.save()
        with patch.dict(os.environ, {"STRATA_SITE_URL": "https://candidate.example.test/"}):
            receipt = MAP.run_check(self.root, "feature.test")
            self.assertTrue(receipt["passed"])
            self.assertEqual(receipt["platform"], sys.platform)
            self.assertNotIn("candidate.example.test", json.dumps(receipt))
            with patch.dict(os.environ, {"UNRELATED_SETTING": "elsewhere"}):
                self.assertEqual(MAP.evidence(self.root, self.registry, self.checks, "feature.test")["status"], "passed")
            os.environ.pop("STRATA_SITE_URL")
            self.assertEqual(MAP.evidence(self.root, self.registry, self.checks, "feature.test")["status"], "stale")
        with patch.dict(os.environ, {"STRATA_SITE_URL": "https://production.example.test/"}):
            self.assertEqual(MAP.evidence(self.root, self.registry, self.checks, "feature.test")["status"], "stale")

    def test_invalid_environment_inputs_are_rejected(self):
        for settings in ("STRATA_SITE_URL", ["STRATA_SITE_URL", "STRATA_SITE_URL"], [{}], ["=VALUE"]):
            with self.subTest(settings=settings):
                self.checks["checks"][0]["environment_inputs"] = settings
                self.assertTrue(any("environment_inputs" in error for error in MAP.validate(self.root, self.registry, self.checks)))

    def test_new_source_expires_prior_evidence(self):
        """A new file must not hide outside a previous explicit-file input closure."""
        self.assertTrue(MAP.run_check(self.root, "feature.test")["passed"])
        self.write("src/new.py", "VALUE = 8\n")
        self.assertEqual(MAP.evidence(self.root, self.registry, self.checks, "feature.test")["status"], "stale")

    def test_unrelated_module_does_not_expire_scoped_evidence(self):
        """A separate capability does not cause unrelated scoped tests to be rerun."""
        self.registry["modules"][0]["paths"] = ["src/feature.py"]
        self.checks["checks"][0]["inputs"] = ["src/feature.py", "tests/test_feature.py"]
        self.save()
        self.assertTrue(MAP.run_check(self.root, "feature.test")["passed"])
        self.write("src/other.py", "VALUE = 6\n")
        self.registry["modules"].append({"id": "other", "paths": ["src/other.py"], "allowed_dependencies": []})
        self.registry["capabilities"].append({"id": "other.value", "module": "other", "state": "partial", "files": ["src/other.py"], "checks": [], "depends_on": []})
        self.save()
        self.assertEqual(MAP.validate(self.root, self.registry, self.checks), [])
        self.assertEqual(MAP.evidence(self.root, self.registry, self.checks, "feature.test")["status"], "passed")

    def test_changed_log_invalidates_evidence(self):
        """Local log integrity is checked, not merely the remembered exit code."""
        receipt = MAP.run_check(self.root, "feature.test")
        log = next(iter(receipt["evidence_files"]))
        self.write(log, "tampered\n")
        self.assertEqual(MAP.evidence(self.root, self.registry, self.checks, "feature.test")["status"], "invalid")

    def test_input_changed_during_passing_test_fails_receipt(self):
        """A successful test that changes its input cannot certify the pre-run snapshot."""
        self.write("tests/test_feature.py", 'import unittest\nfrom pathlib import Path\nclass FeatureTest(unittest.TestCase):\n    def test_mutate(self):\n        Path("src/feature.py").write_text("VALUE = 9\\n")\n        self.assertTrue(True)\n')
        receipt = MAP.run_check(self.root, "feature.test")
        self.assertEqual(receipt["exit_code"], 0)
        self.assertFalse(receipt["inputs_unchanged"])
        self.assertFalse(receipt["passed"])

    def test_zero_tests_and_skips_cannot_pass(self):
        """Exit zero does not turn empty or skipped unittest suites into acceptance."""
        self.write("tests/test_feature.py", "import unittest\n")
        self.assertFalse(MAP.run_check(self.root, "feature.test")["passed"])
        self.write("tests/test_feature.py", 'import unittest\nclass FeatureTest(unittest.TestCase):\n    @unittest.skip("missing device")\n    def test_skip(self):\n        pass\n')
        receipt = MAP.run_check(self.root, "feature.test")
        self.assertFalse(receipt["passed"])
        self.assertEqual(receipt["counts"]["skipped"], 1)

    def test_planned_capabilities_cannot_be_verified(self):
        """A passing unrelated command cannot certify work still declared planned."""
        self.registry["capabilities"][0]["state"] = "planned"
        self.save()
        with self.assertRaisesRegex(ValueError, "planned"):
            MAP.run_check(self.root, "feature.test")

    def test_unittest_expected_failure_is_not_full_pass(self):
        """Expected failures and unexpected successes retain a nonpassing boundary."""
        for suffix in ["OK (expected failures=1)", "OK (skipped=1)", "FAILED (unexpected successes=1)"]:
            with self.subTest(suffix=suffix):
                self.assertFalse(MAP.parse_unittest("Ran 1 test in 0.001s\n\n" + suffix)["passed"])

    def test_junit_counts_real_cases_and_hidden_failures(self):
        """Nested testcase failures and skips override aggregate green-looking output."""
        path = self.root / "result.xml"
        for xml in ['<testsuite tests="1"><testcase name="a"/></testsuite>', '<testsuites tests="1"><testsuite><testcase name="a"><failure/></testcase></testsuite></testsuites>', '<testsuite tests="1"><testcase name="a"><skipped/></testcase></testsuite>']:
            path.write_text(xml)
            result = MAP.parse_junit([path])
            self.assertEqual(result["tests"], 1)
            self.assertEqual(result["passed"], "failure" not in xml and "skipped" not in xml)
        path.write_text('<testsuite tests="100"/>')
        with self.assertRaises(ValueError):
            MAP.parse_junit([path])

    def test_junit_rejects_entities_and_disabled_cases(self):
        """Untrusted XML cannot request entity expansion or conceal disabled tests."""
        path = self.root / "result.xml"
        path.write_text('<!DOCTYPE testsuite [<!ENTITY a "a">]><testsuite/>')
        with self.assertRaises(ValueError):
            MAP.parse_junit([path])
        path.write_text('<testsuite tests="1" disabled="1"><testcase name="a"/></testsuite>')
        self.assertFalse(MAP.parse_junit([path])["passed"])

    def test_junit_rejects_invalid_roots_and_negative_counts(self):
        """Arbitrary XML and impossible suite statistics are not a test report."""
        path = self.root / "result.xml"
        for xml in ['<not_a_test_report><testcase name="a"/></not_a_test_report>', '<testsuite tests="1" errors="-2"><testcase name="a"/></testsuite>', '<testsuite tests="1"><testcase/></testsuite>']:
            with self.subTest(xml=xml):
                path.write_text(xml)
                with self.assertRaises(ValueError):
                    MAP.parse_junit([path])

    def preserve_discovery(self):
        """Keep the fixture suite registered while replacing the first command."""
        self.checks["checks"].append(dict(self.checks["checks"][0], id="feature.discovery"))
        self.registry["capabilities"][0]["checks"].append("feature.discovery")

    def test_old_junit_report_cannot_certify_new_exit_zero(self):
        """A pre-existing report must be regenerated by the registered command."""
        self.write(".local/result.xml", '<testsuite tests="1"><testcase name="old"/></testsuite>')
        self.preserve_discovery()
        self.checks["checks"][0].update(command=["python", "-c", "pass"], result_parser="junit", result_path=".local/result.xml")
        self.save()
        receipt = MAP.run_check(self.root, "feature.test")
        self.assertFalse(receipt["passed"])
        self.assertFalse(receipt["outputs_fresh"])

    def test_build_requires_new_nonempty_artifact(self):
        """A stale APK and zero exit are insufficient, but a fresh deterministic build is allowed."""
        self.write(".local/app.apk", "synthetic package")
        check = self.checks["checks"][0]
        self.preserve_discovery()
        check.update(kind="build", result_parser="artifact", artifacts=[".local/app.apk"], command=["python", "-c", "pass"])
        self.save()
        self.assertFalse(MAP.run_check(self.root, "feature.test")["passed"])
        check["command"] = ["python", "-c", "from pathlib import Path; Path('.local/app.apk').write_text('synthetic package')"]
        self.save()
        receipt = MAP.run_check(self.root, "feature.test")
        self.assertTrue(receipt["passed"], receipt)
        self.assertIsNone(receipt["counts"]["tests"])
        self.write(".local/app.apk", "changed package")
        self.assertEqual(MAP.evidence(self.root, self.registry, self.checks, "feature.test")["status"], "invalid")

    def test_fixed_report_checks_are_serialized(self):
        """A project-wide lock prevents cross-check fixed output collisions."""
        self.write(".local/harness/locks/runner.lock", '{"pid": 1}')
        with self.assertRaisesRegex(ValueError, "already running"):
            MAP.run_check(self.root, "feature.test")

    def test_timeout_keeps_blocking_lock_for_process_review(self):
        """A timed-out parent does not prove its descendants have stopped writing outputs."""
        self.preserve_discovery()
        self.checks["checks"][0].update(command=["python", "-c", "import time; time.sleep(2)"], timeout_seconds=0.05)
        self.save()
        receipt = MAP.run_check(self.root, "feature.test")
        self.assertFalse(receipt["passed"])
        self.assertTrue(receipt["requires_process_review"])
        lock = self.root / ".local/harness/locks/runner.lock"
        self.assertEqual(json.loads(lock.read_text())["status"], "blocked_until_descendant_processes_are_checked")
        with self.assertRaisesRegex(ValueError, "already running"):
            MAP.run_check(self.root, "feature.test")

    def test_impact_and_parallel_conflict_find_shared_consumers(self):
        """Two distinct writes can still share dependent validation scope."""
        base = self.registry["capabilities"][0]
        self.registry["capabilities"].append({"id": "feature.reader", "module": "feature", "state": "planned", "depends_on": [base["id"]], "files": [], "checks": []})
        self.assertEqual(MAP.impact(self.registry, base["id"])["affected"], ["feature.reader", "feature.value"])
        rows = MAP.conflicts(self.root, self.registry, {"tasks": [{"id": "a", "files": ["src/feature.py"], "capabilities": [base["id"]]}, {"id": "b", "files": ["src/reader.py"], "capabilities": ["feature.reader"]}]})
        self.assertEqual(rows[0]["overlapping_files"], [])
        self.assertEqual(rows[0]["shared_impact"], ["feature.reader"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
