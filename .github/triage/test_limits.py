"""Exercise credit controls and response handling with a fixed clock and no network."""

import json
import os
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import ANY, patch

import assistant
import policy

NOW = datetime(2026, 1, 1, tzinfo=UTC)
PILOT = "pilot:2026-01-02"
ACTIVE = "active:2026-01-02:77"
PLAN = {"mode": "pilot", "locations": [{}], "fingerprint": "new"}


class LimitsTests(unittest.TestCase):
    def test_explicit_short_lived_grants(self):
        self.assertEqual(policy.cutoff(ACTIVE, "review", NOW)[1], 77)
        for value in ("", "pilot:2026-02-31", "pilot:2026-01-01", "pilot:2026-01-09", ACTIVE):
            self.assertIsNone(policy.cutoff(value, "pilot", NOW))
        self.assertIsNone(policy.cutoff(PILOT, "failure", NOW))
        self.assertIsNone(policy.cutoff(PILOT, "pilot", NOW + timedelta(hours=23, minutes=59)))
        self.assertEqual(policy.decide(PLAN, "", NOW), "credit-gate-closed")

    @patch("policy.github")
    def test_active_requires_owner_pilot_marker(self, github):
        run = {
            "path": ".github/workflows/triage.yml", "event": "workflow_dispatch", "head_branch": "main",
            "head_repository": {"id": policy.REPO_ID}, "actor": {"id": policy.OWNER},
            "conclusion": "success", "created_at": NOW.isoformat(),
        }
        marker = {"name": "fe-pilot-candidate", "expired": False}
        empty = {"total_count": 0, "artifacts": []}
        for change, artifact, result in (
            ({}, marker, "reserve"),
            ({"actor": {"id": 0}}, marker, "pilot-unverified"),
            ({"head_branch": "feature"}, marker, "pilot-unverified"),
            ({"conclusion": "failure"}, marker, "pilot-unverified"),
            ({"created_at": (NOW - timedelta(days=7)).isoformat()}, marker, "pilot-unverified"),
            ({}, marker | {"expired": True}, "pilot-unverified"),
            ({}, marker | {"name": "unrelated"}, "pilot-unverified"),
        ):
            github.reset_mock()
            github.side_effect = [run | change, {"artifacts": [artifact]}, empty]
            self.assertEqual(policy.decide(PLAN | {"mode": "failure"}, ACTIVE, NOW), result)
            self.assertEqual(github.call_args_list[0].args, ("actions/runs/77",))

    @patch("policy.github")
    def test_partial_or_missing_ledger_denies_a_call(self, github):
        github.side_effect = [{"total_count": 1, "artifacts": []}, TimeoutError()]
        for _ in range(2):
            self.assertEqual(policy.decide(PLAN, PILOT, NOW), "accounting-unavailable")

    def test_rolling_limits_and_duplicate(self):
        def claims(n, hours):
            stamp = (NOW - timedelta(hours=hours)).isoformat()
            return [{"name": f"fe-claim-{i}", "created_at": stamp} for i in range(n)]

        self.assertEqual(policy.budget(claims(1, 720), "0", NOW), "duplicate")
        for count, hours in ((2, 24), (8, 720)):
            self.assertEqual(policy.budget(claims(count, hours - 1), "new", NOW), "budget-exhausted")
            self.assertEqual(policy.budget(claims(count, hours), "new", NOW), "reserve")


@patch.dict(os.environ, {}, clear=True)
class ClientTests(unittest.TestCase):
    @patch("http.client.HTTPSConnection")
    def test_missing_key_and_oversize_body(self, connection):
        self.assertEqual(assistant.openai(), ("key-unavailable", None))
        os.environ["OPENAI_API_KEY"] = "fake"
        self.assertEqual(assistant.openai(b"x" * (assistant.MAX_BYTES + 1)), ("input-rejected", None))
        connection.assert_not_called()

    @patch("http.client.HTTPSConnection")
    def test_probe_reads_metadata_only(self, connection):
        os.environ["OPENAI_API_KEY"] = "fake"
        client = connection.return_value
        response = client.getresponse.return_value
        response.status = 200
        response.read.return_value = json.dumps({"id": assistant.MODEL}).encode()
        self.assertEqual(assistant.openai(), ("model-visible", None))
        connection.assert_called_once_with("api.openai.com", timeout=ANY)
        client.request.assert_called_once_with("GET", "/v1/models/" + assistant.MODEL, None, ANY)
        self.assertNotIn("OPENAI_API_KEY", os.environ)

    def test_no_redirect_retry_or_echo(self):
        for status in (302, 429, 503, None):
            with patch("http.client.HTTPSConnection") as connection:
                os.environ["OPENAI_API_KEY"] = "fake"
                client = connection.return_value
                if status:
                    client.getresponse.return_value.status = status
                else:
                    client.getresponse.side_effect = TimeoutError("private data")
                expected = f"http-{status}" if status else "transport-error"
                self.assertEqual(assistant.openai(b"{}"), (expected, None))
                connection.assert_called_once_with("api.openai.com", timeout=ANY)
                client.request.assert_called_once_with("POST", "/v1/responses", b"{}", ANY)
                client.close.assert_called_once()

    def test_reject_invalid_or_unsafe_output(self):
        data = assistant.example_response()
        answer, usage = assistant.validate(data, 1)
        for change in ({"status": "incomplete"}, {"model": "other"}, {"output": []},
                       {"usage": usage | {"output_tokens": assistant.MAX_OUTPUT + 1}},
                       {"usage": usage | {"input_tokens": -1}}):
            with self.assertRaises(ValueError):
                assistant.validate(data | change, 1)
        for change in ({"location": -1}, {"location": 1}, {"location": True}, {"confidence": "unknown"},
                       {"extra": "field"}, {"fix": "https://example.invalid"}, {"test": "x\n::warning::x"},
                       {"cause": "Bearer fake"}, {"related": "x " * 161}):
            data["output"][0]["content"][0]["text"] = json.dumps(answer | change)
            with self.assertRaises(ValueError):
                assistant.validate(data, 1)
