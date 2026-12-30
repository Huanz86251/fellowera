"""Read matching small JSON reports with an authenticated GitHub CLI. Never unpack artifacts."""

import argparse
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
import sys
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from collect import REPO, REPO_ID


def fetch(path):
    return subprocess.run(
        ["gh", "api", "--hostname", "github.com", f"repos/{REPO}/actions/{path}"],
        check=True, stdout=subprocess.PIPE, timeout=20,
    ).stdout


def report(archive, sha, source_run):
    if len(archive) > 64_000:
        return None
    with ZipFile(BytesIO(archive)) as files:
        if sorted(files.namelist()) != ["report.json", "report.md"] or files.getinfo("report.json").file_size > 16_384:
            return None
        item = json.loads(files.read("report.json"))
    if item["sha"] != sha or item["mode"] not in ("failure", "review", "replay"):
        return None
    if source_run and item["source_run"] != source_run:
        return None
    return item


def reports(sha, source_run=None, analysis_run=None):
    if analysis_run:
        runs = [json.loads(fetch(f"runs/{int(analysis_run)}"))]
    else:
        runs = json.loads(fetch(f"workflows/triage.yml/runs?head_sha={sha}&per_page=20"))["workflow_runs"]
    found = {}
    for run in runs:
        if (run["head_repository"]["id"] != REPO_ID or run["head_branch"] != "main"
                or run["path"] != ".github/workflows/triage.yml"
                or run["event"] not in ("workflow_run", "workflow_dispatch")
                or run["conclusion"] != "success"):
            continue
        number = int(run["id"])
        artifacts = json.loads(fetch(f"runs/{number}/artifacts?per_page=100"))["artifacts"]
        for artifact in artifacts:
            if (artifact["expired"] or artifact["size_in_bytes"] > 64_000 or not re.fullmatch(
                    f"fe-triage-{number}-[0-9]+(-offline)?", artifact["name"])):
                continue
            item = report(fetch(f'artifacts/{int(artifact["id"])}/zip'), sha, source_run)
            if item:
                key = item["fingerprint"]
                priority = {"analyzed": 3, "duplicate": 1, "evidence-only": 0}.get(item["status"], 2)
                if key not in found or priority > found[key][0]:
                    found[key] = priority, {"analysis_run": number, **item}
    return [item for _, item in found.values()]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sha", type=str)
    parser.add_argument("--source-run", type=int)
    parser.add_argument("--analysis-run", type=int)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-f0-9]{40}", args.sha):
        parser.error("Use a full lowercase commit SHA.")
    print(json.dumps(reports(args.sha, args.source_run, args.analysis_run), ensure_ascii=True, indent=2))
