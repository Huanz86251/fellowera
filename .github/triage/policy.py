"""Conservative reservations shared by manual reviews and automatic diagnostics."""

from datetime import datetime, timedelta, timezone
from http.client import HTTPException
import re

from collect import github, OWNER, REPO_ID

CLAIM = "fe-claim-"
DAY_LIMIT = 2
MONTH_LIMIT = 8


def cutoff(value, mode, now):
    # UTC, exclusive. No positive default and no implicit renewal.
    if not re.fullmatch(r"(?:pilot:\d{4}-\d{2}-\d{2}|active:\d{4}-\d{2}-\d{2}:[1-9][0-9]{0,15})", value):
        return None
    stage, date, *rest = value.split(":")
    try:
        end = datetime.fromisoformat(date).replace(tzinfo=timezone.utc)
    except ValueError:
        return None
    if not now + timedelta(minutes=2) < end <= now + timedelta(days=7):
        return None
    if stage == "pilot" and mode == "pilot":
        return end, None
    if stage == "active" and mode in ("failure", "review"):
        return end, int(rest[0])
    return None


def pilot_ok(run_id, now):
    run = github(f"actions/runs/{run_id}")
    if (run["path"] != ".github/workflows/triage.yml" or run["head_repository"]["id"] != REPO_ID
            or run["event"] != "workflow_dispatch" or run["head_branch"] != "main"
            or run["actor"]["id"] != OWNER or run["conclusion"] != "success"
            or datetime.fromisoformat(run["created_at"]) <= now - timedelta(days=7)):
        return False
    artifacts = github(f"actions/runs/{run_id}/artifacts?per_page=100")["artifacts"]
    return any(a["name"] == "fe-pilot-candidate" and not a["expired"] for a in artifacts)


def ledger():
    # Incomplete data can never authorize a request. Count timed-out calls as spent.
    seen = {}
    for page in range(1, 11):
        result = github(f"actions/artifacts?per_page=100&page={page}")
        for item in result["artifacts"]:
            seen[item["id"]] = item
        if len(seen) == result["total_count"]:
            return list(seen.values())
        if len(result["artifacts"]) < 100:
            break
    raise ValueError("Incomplete reservation ledger")


def budget(history, fingerprint, now):
    today, month = 0, 0
    for item in history:
        name = item["name"]
        if not name.startswith(CLAIM):
            continue
        if name == CLAIM + fingerprint:
            return "duplicate"
        age = now - datetime.fromisoformat(item["created_at"])
        if age < timedelta(days=30):
            month += 1
        if age < timedelta(days=1):
            today += 1
    if today >= DAY_LIMIT or month >= MONTH_LIMIT:
        return "budget-exhausted"
    return "reserve"


def decide(plan, grant, now):
    mode = plan["mode"]
    if mode in ("synthetic", "model-check", "replay"):
        return mode
    if not plan["locations"]:
        return "insufficient-context"
    window = cutoff(grant, mode, now)
    if not window:
        return "credit-gate-closed"
    try:
        if window[1] and not pilot_ok(window[1], now):
            return "pilot-unverified"
        return budget(ledger(), plan["fingerprint"], now)
    except (HTTPException, OSError, ValueError, KeyError, TypeError):
        return "accounting-unavailable"
