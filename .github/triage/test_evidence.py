"""Synthetic checkout and diagnostics. No CI artifacts or network access."""

import tempfile
import unittest
from pathlib import Path

from evidence import extract, public_file, source


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.write("src/convert.js", "function convert(x) {\n  return x * 2;\n}\n")
        self.write("tests/browser/view.spec.js", "expect(actual).toBe(expected);\n")
        self.write("tests/export.test.mjs", "assert.equal(x, y);\n")
        self.write(".github/pdf-table-checks/check.py", "assert actual == expected\n")

    def write(self, path, text):
        file = self.root / path
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_text(text)
        return file

    def test_only_fixed_facts_and_verified_frames(self):
        cases = [
            (
                "[chromium] › view.spec.js:1:4 › Canary\nTest timeout of 35000ms exceeded",
                "timeout",
                "playwright",
                "tests/browser/view.spec.js",
            ),
            (
                f"ERR_ASSERTION\n  at TestContext.Canary ({self.root.as_uri()}/tests/export.test.mjs:1:9)",
                "assertion",
                "node-test",
                "tests/export.test.mjs",
            ),
            (
                '  File ".github/pdf-table-checks/check.py", line 1, in Canary\nTypeError: Canary',
                "type",
                "python",
                ".github/pdf-table-checks/check.py",
            ),
            (
                "::error file=src/convert.js,line=1,col=3::SyntaxError: Canary",
                "syntax",
                None,
                "src/convert.js",
            ),
        ]
        for log, kind, runner, path in cases:
            with self.subTest(path=path):
                facts = [kind, runner] if runner else [kind]
                result = extract(log + "\nCanary@example.invalid payload token=Canary", self.root)
                self.assertEqual(
                    result, {"facts": sorted(facts), "kind": kind, "frames": [{"path": path, "line": 1}]}
                )

    def test_playwright_progress_cannot_displace_failure(self):
        progress = "[1/2] [chromium] › view.spec.js:1:4 › Canary"
        failure = "  at convert (/home/runner/work/fellowera/fellowera/src/convert.js:2:5)"
        result = extract(progress + "\n" + failure, self.root)
        self.assertEqual(result["frames"], [{"path": "src/convert.js", "line": 2}])

    def test_denied_files_and_invalid_coordinates(self):
        denied = [
            ".env.js",
            "src/key.js",
            "src/node_modules/file.js",
            "tests/fixtures/input.js",
            "scripts/latex-account-mcp-authorization.mjs",
            "scripts/deploy.py",
            ".github/workflows/check.py",
            "src/secret.mjs",
            "src/report.txt",
        ]
        for path in denied:
            self.write(path, "pass")
        (self.root / "src/link.js").symlink_to(self.root / "src/convert.js")
        (self.root / "src/other").symlink_to(self.root / "tests")
        denied.extend(
            [
                "src/link.js",
                "src/other/export.test.mjs",
                "src/../src/convert.js",
                "../src/convert.js",
                "/tmp/src/convert.js",
                "src/absent.js",
            ]
        )
        for path in denied:
            self.assertFalse(public_file(self.root, path), path)
            self.assertIsNone(source(self.root, path, 1))
        log = "\n".join(f"at {path}:1:1" for path in denied)
        log += "\nsrc/convert.js:0:3\nsrc/convert.js:4:3"
        self.assertEqual(extract(log, self.root), {"kind": "unknown", "frames": [], "facts": []})

    def test_size_limits_and_duplicates(self):
        self.write("src/long.js", ("apply(" + "value, " * 28 + "true);\n") * 30)
        log = "x" * 2_000_000 + "\n" + "\n".join(f"at src/long.js:{i}:9" for i in [1, *range(1, 30)])
        frames = extract(log, self.root)["frames"]
        self.assertEqual([x["line"] for x in frames], list(range(1, 7)))
        snippet = source(self.root, "src/long.js", 15)["snippet"]
        self.assertIn("15 apply(", snippet)
        self.assertLessEqual(len(snippet.encode()), 1300)

    def test_left_a_nested_helper(self):
        path = "tests/browser/view.spec.js"
        self.write(path, "test('Canary', () => {\n  function edit() {\n    apply();\n  }\n  edit();\n});\n")
        self.assertEqual(source(self.root, path, 3)["function"], "edit")
        self.assertEqual(source(self.root, path, 5)["function"], "test")

    def test_js_redaction(self):
        path = "scripts/latex-account-mcp-file-context.mjs"
        self.write(
            path,
            "/* Canary\n" * 10
            + """Canary */
export function read(value) {
  const note = `Canary ${wrap(`Canary ${Canary}`)}
    Canary`;
  const label = "Canary"; // Canary
  const token = Canary;
  const pattern = /Canary/i;
  return value.trim() || 'Canary';
}
""",
        )
        result = source(self.root, path, 17)
        self.assertEqual(result["function"], "read")
        self.assertIn("return value.trim()", result["snippet"])
        self.assertNotIn("Canary", str(result))

    def test_jsx_and_python_literals(self):
        path = "src/view.jsx"
        self.write(path, "export function View() { return <p>Canary</p>; }")
        self.assertNotIn("Canary", str(source(self.root, path, 1)))
        path = ".github/pdf-table-checks/check.py"
        self.write(
            path,
            '''def compare(value):
    text = """Canary
    Canary"""
    msg = f"Canary {Canary}"
    assert value == "Canary"  # Canary
''',
        )
        result = source(self.root, path, 5)
        self.assertEqual(result["function"], "compare")
        self.assertIn("assert value ==", result["snippet"])
        self.assertNotIn("Canary", str(result))
