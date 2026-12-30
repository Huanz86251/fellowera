"""Trusted run simulation. The network is replaced even on the successful pilot path."""

from contextlib import chdir
from datetime import UTC, datetime, timedelta
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import assistant
import collect
import main
import policy

SHA = "a" * 40
REPO = {"id": collect.REPO_ID, "private": False, "default_branch": "main"}
RUN = {
    "head_sha": SHA, "path": ".github/workflows/verify.yml", "workflow_id": 462360789,
    "head_repository": REPO, "repository": REPO, "head_branch": "main",
    "status": "completed", "conclusion": "failure", "event": "push",
}
JOBS = {"jobs": [{"id": 45, "conclusion": "failure", "check_run_url": "https://api.github.com/check-runs/8"}]}


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(chdir(self.enterContext(TemporaryDirectory())))
        self.enterContext(patch.dict(os.environ, {
            "GITHUB_OUTPUT": "out", "GITHUB_EVENT_PATH": "event", "GITHUB_SHA": SHA,
            "GITHUB_EVENT_NAME": "workflow_dispatch",
        }, clear=True))
        self.http = self.enterContext(patch("http.client.HTTPSConnection"))
        self.github = self.enterContext(patch("collect.github"))
        self.grant = "pilot:" + (datetime.now(UTC) + timedelta(days=2)).date().isoformat()
        self.directory = Path("report")

    def report(self):
        return json.loads((self.directory / "report.json").read_text())

    def test_offline_synthetic_report(self):
        event = {"sender": {"id": collect.OWNER}, "ref": "refs/heads/main",
                 "repository": REPO, "inputs": {"mode": "synthetic"}}
        Path("event").write_text(json.dumps(event))
        plan = collect.collect()
        main.stage(plan, self.grant, self.directory)
        report = self.report()
        self.assertEqual(report["status"], "offline-example")
        self.assertEqual(report["locations"][0]["function"], "count_rows")
        self.assertEqual(report["api_attempts"], 0)
        self.assertNotIn("snippet", report["locations"][0])
        self.assertNotIn("plan=", Path("out").read_text())
        self.assertLess((self.directory / "report.md").stat().st_size, report["log_bytes_examined"] // 20)
        self.http.assert_not_called()
        self.github.assert_not_called()

    def test_owner_dispatch_only(self):
        event = {"sender": {"id": collect.OWNER}, "ref": "refs/heads/main",
                 "repository": REPO, "inputs": {"mode": "model-check"}}
        for change in ({"sender": {"id": 1}}, {"repository": REPO | {"private": True}},
                       {"ref": "refs/heads/other"}, {"repository": REPO | {"id": 5}}):
            Path("event").write_text(json.dumps(event | change))
            self.assertIsNone(collect.collect())
        Path("event").write_text(json.dumps(event))
        os.environ["GITHUB_EVENT_NAME"] = "pull_request_target"
        self.assertIsNone(collect.collect())

    def test_untrusted_upstream_never_reads_logs(self):
        for change in ({"head_repository": {"id": 1}}, {"repository": {"id": 5}}, {"head_branch": "other"},
                       {"event": "pull_request"}, {"event": "workflow_run"}, {"workflow_id": 1},
                       {"path": ".github/workflows/triage.yml"}, {"head_sha": "invalid"}):
            self.github.reset_mock()
            self.github.return_value = RUN | change
            self.assertIsNone(collect.from_run(22, SHA))
            self.github.assert_called_once_with("actions/runs/22")

    def test_success_needs_a_quality_annotation(self):
        jobs = {"jobs": [JOBS["jobs"][0] | {"conclusion": "success"}]}
        note = {"path": "src/data/json.js", "start_line": 50, "annotation_level": "warning"}
        for title in ("Deprecated runtime", "FellowEra quality"):
            self.github.side_effect = [RUN | {"conclusion": "success"}, jobs, [note | {"title": title}]]
            plan = collect.from_run(22, SHA)
            if title == "FellowEra quality":
                self.assertEqual(plan["kind"], "quality-finding")
            else:
                self.assertIsNone(plan)

    def test_real_source_sanitized_and_rerun_stable(self):
        log = ("New hook dependency warning src/data/json.js 48 privacy@example.invalid\n"
               "Bearer synthetic-canary\n at invalid (src/private/account.js:5:2)")
        self.github.side_effect = [RUN, JOBS, log] * 3
        plan = collect.from_run(22, SHA)
        self.assertEqual(plan["kind"], "hook-dependency")
        self.assertEqual(plan["locations"][0]["function"], "parseJson")
        body = assistant.request_bytes(plan["kind"], plan["signals"], plan["locations"])
        for needle in (b"example.invalid", b"private/account", b"synthetic-canary", SHA.encode()):
            self.assertNotIn(needle, body)
        self.assertEqual(plan["fingerprint"], collect.from_run(42, SHA)["fingerprint"])
        self.github.side_effect = [RUN, JOBS, log, ValueError("Unavailable")]
        stale = collect.from_run(42, "b" * 40)
        self.assertFalse(stale["locations"])
        self.assertEqual(policy.decide(stale, self.grant, datetime.now(UTC)), "replay")
        main.stage(plan, "", self.directory)
        self.assertEqual(self.report()["status"], "credit-gate-closed")
        self.assertNotIn("plan=", Path("out").read_text())
        self.http.assert_not_called()

    def test_replay_uses_historical_function_and_call_site(self):
        from base64 import b64encode

        path = "src/data/json.js"
        blob = b"function historicalParser() {\n    return parse();\n}\n"
        self.github.side_effect = [
            RUN, JOBS, f"1) {path}:1:1\nAssertionError\n   at parse ({path}:2:5)",
            {"type": "file", "path": path, "encoding": "base64", "size": len(blob),
             "content": b64encode(blob).decode()},
        ]
        result = collect.from_run(42, "b" * 40)
        [site] = result["locations"]
        self.assertEqual((site["line"], site["function"]), (2, "historicalParser"))
        self.assertIn("historical-source", result["signals"])

    def test_module_allowlist_and_size(self):
        for name, (_, functions) in collect.MODULES.items():
            plan = collect.module(SHA, name)
            self.assertEqual([site["function"] for site in plan["locations"]], list(functions))
            assistant.request_bytes(plan["kind"], [], plan["locations"])
        with self.assertRaises(KeyError):
            collect.module(SHA, "../../.env")

    @patch("policy.ledger", return_value=[])
    def test_mock_pilot_and_duplicate(self, ledger):
        plan = collect.synthetic(SHA, "pilot")
        main.stage(plan, self.grant, self.directory)
        self.assertEqual(self.report()["status"], "evidence-only")
        main.prepare(plan, self.grant, self.directory)
        self.assertEqual(self.report()["status"], "reserved")
        main.analyze(plan, self.grant, self.directory)
        self.assertEqual(self.report()["status"], "reservation-rejected")
        self.http.assert_not_called()
        os.environ.update(OPENAI_API_KEY="not-a-real-key", CLAIM_ID="123")
        connection = self.http.return_value
        response = connection.getresponse.return_value
        response.status = 200
        response.read.return_value = json.dumps(assistant.example_response())
        main.analyze(plan, self.grant, self.directory)
        self.assertEqual(self.report()["status"], "pilot-candidate")
        self.assertIn("pilot=true", Path("out").read_text())
        method, path, body, _headers = connection.request.call_args.args
        self.assertEqual((method, path), ("POST", "/v1/responses"))
        self.assertNotIn(b"not-a-real-key", body)
        self.assertNotIn(b"canary", body)
        payload = json.loads(body)
        self.assertFalse(payload["store"])
        self.assertFalse(payload["tools"])
        self.assertEqual(payload["max_output_tokens"], assistant.MAX_OUTPUT)
        self.assertTrue(payload["text"]["format"]["strict"])
        ledger.return_value = [{"name": policy.CLAIM + plan["fingerprint"]}]
        main.prepare(plan, self.grant, self.directory)
        self.assertEqual(self.report()["status"], "duplicate")
        connection.request.assert_called_once()

    def test_read_only_matching_artifacts_and_prefer_analysis(self):
        from io import BytesIO
        from zipfile import ZipFile
        import read

        def archive(status):
            output = BytesIO()
            with ZipFile(output, "w") as files:
                files.writestr("report.json", json.dumps({
                    "sha": SHA, "mode": "failure", "status": status, "source_run": 31, "fingerprint": "abc",
                }))
                files.writestr("report.md", "Sample")
            return output.getvalue()

        self.assertIsNone(read.report(archive("analyzed"), "b" * 40, None))
        self.assertIsNone(read.report(archive("analyzed"), SHA, 55))
        run = {**RUN, "id": 45, "path": ".github/workflows/triage.yml", "event": "workflow_run", "conclusion": "success"}
        artifacts = [{"name": f"fe-triage-45-{i}", "expired": False, "size_in_bytes": 1000, "id": i} for i in (1, 2)]
        with patch("read.fetch", side_effect=[
            json.dumps({"workflow_runs": [run]}), json.dumps({"artifacts": artifacts}),
            archive("analyzed"), archive("duplicate"),
        ]):
            [result] = read.reports(SHA, 31)
            self.assertEqual(result["status"], "analyzed")
