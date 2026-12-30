"""Select trusted runs and reduce untrusted diagnostics on a runner without the model key."""

from base64 import b64decode
from hashlib import sha256
from http.client import HTTPException, HTTPSConnection
import inspect
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from assistant import compact
from evidence import extract, public_file, source

REPO = "Huanz86251/fellowera"
REPO_ID = 1499425860
OWNER = 189935430
WORKFLOWS = {
    472308580: "bug-discovery.yml",
    472360729: "quality.yml",
    462360789: "verify.yml",
}
MODULES = {
    "pdf-signatures": ("src/pdf/edit/signature-type.js", ("loadSigningFonts", "paintSignatureName")),
    "worksheet-pdf": ("src/pdf/edit/workbook-pdf.js", ("columnSlice", "workbookPdf")),
    "svg-text": ("src/diagram/svg-elements.js", ("svgTextItems", "walk", "push")),
    "json": ("src/data/json.js", ("parseJson", "parseAtDepth", "parseDocumentJson")),
    "json-schema": ("src/data/schema-formats.js", ("uri",)),
    "mcp-search": ("scripts/latex-account-mcp-file-context.mjs", ("searchExcerpt", "mcpLiteralMatches", "manuscriptSearch")),
    "review": ("src/latex/cloudReviewDecision.js", ("normalizeReviewDecision", "sameDecisionTopic")),
}
ROOT = Path(__file__).resolve().parents[2]
AUTOMATIC = {"failure", "timed_out", "startup_failure", "success"}


def github(path, *, log=False):
    """Only the GitHub API receives its token. Signed log links never receive authorization."""
    conn = HTTPSConnection("api.github.com", timeout=12)
    headers = {"Authorization": "Bearer " + os.environ["GH_TOKEN"], "User-Agent": "FellowEra-read-only-triage"}
    try:
        conn.request("GET", "/repos/" + REPO + "/" + path, headers=headers)
        reply = conn.getresponse()
        if log and reply.status == 302:
            target = urlsplit(reply.getheader("Location", ""))
            if (target.scheme != "https" or not target.hostname or target.port not in (443, None)
                    or not target.hostname.endswith((".blob.core.windows.net", ".actions.githubusercontent.com"))):
                raise ValueError("Unexpected log origin")
            conn.close()
            conn = HTTPSConnection(target.hostname, timeout=15)
            conn.request("GET", target.path + "?" + target.query)
            reply = conn.getresponse()
        if reply.status != 200:
            raise ValueError("Diagnostic metadata unavailable")
        if log:
            # Azure signed links need not implement suffix ranges. Keep just the tail in memory.
            tail = b""
            for _ in range(256):
                chunk = reply.read(65536)
                if not chunk:
                    break
                tail = tail[-983040:] + chunk
            return tail.decode(errors="replace")
        return json.loads(reply.read(4_000_000))
    finally:
        conn.close()


def trusted(run):
    return (run["head_repository"]["id"] == REPO_ID and run["repository"]["id"] == REPO_ID
            and run["head_branch"] == "main" and run["event"] in ("push", "schedule", "workflow_dispatch")
            and run["status"] == "completed" and run["conclusion"] in AUTOMATIC
            and run["workflow_id"] in WORKFLOWS
            and run["path"] == ".github/workflows/" + WORKFLOWS[run["workflow_id"]]
            and re.fullmatch("[a-f0-9]{40}", run["head_sha"]) is not None)


def plan(sha, mode, kind, facts, locations, *, run=None, size=0):
    unique = {}
    for item in locations:
        if item:
            unique.setdefault((item["path"], item["line"]), item)
    selected = list(unique.values())[:3]
    primary = selected[0] if selected else {}
    # Stable across reruns and CI providers. Exclude timestamps, IDs, log contents and secrets.
    basis = [sha, kind, primary.get("path"), primary.get("line")]
    digest = sha256(compact(basis).encode()).hexdigest()[:24]
    return {"sha": sha, "mode": mode, "kind": kind, "signals": facts, "locations": selected,
            "fingerprint": digest, "source_run": run, "log_bytes_examined": size}


def module(sha, name):
    file, functions = MODULES[name]
    lines = (ROOT / file).read_text().splitlines()
    locations = []
    for fn in functions:
        for line, text in enumerate(lines, 1):
            if re.search(r"\bfunction " + re.escape(fn) + r"\(", text):
                item = source(ROOT, file, line + 3)
                if item and any("function " + fn + "(" in row for row in item["snippet"].splitlines()):
                    locations.append({**item, "function": fn})
                break
    return plan(sha, "review", "review-" + name, [], locations)


def count_rows(first, last):
    if first > last:
        return 0
    return last - first


def synthetic(sha, mode):
    # A generated failure with noisy output and deliberately irrelevant private-looking data.
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        path = "src/rows.py"
        (root / "src").mkdir()
        (root / path).write_text(inspect.getsource(count_rows))
        got = count_rows(2, 2)
        if got != 0 or count_rows(5, 2) != 0:
            raise ValueError("Synthetic fault or control changed")
        log = "ok - synthetic check\n" * 3000 + f'  File "src/rows.py", line 4\nAssertionError: {got} != 1\n'
        log += "ignored@example.invalid Bearer canary-not-a-real-secret\n"
        finding = extract(log, root)
        sample = source(root, **finding["frames"][0])
        if not sample or finding["kind"] != "assertion":
            raise ValueError("Synthetic diagnosis lost its source")
        return plan(sha, mode, "assertion", ["python", "inclusive-row-count", "expected-one-got-zero"],
                    [sample], size=len(log))


def previous_sources(frames, sha, root):
    # Only read data for paths already verified in the current tree. No checkout or execution.
    for path in dict.fromkeys(frame["path"] for frame in frames[:3]):
        if not public_file(ROOT, path):
            continue
        try:
            blob = github(f"contents/{path}?ref={sha}")
            if (blob["path"] != path or blob["encoding"] != "base64" or blob["type"] != "file"
                    or not 0 < blob["size"] <= 512 * 1024):
                continue
            data = b64decode(blob["content"].replace("\n", ""), validate=True)
            if len(data) == blob["size"]:
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                (root / path).write_bytes(data)
        except (ValueError, KeyError, OSError, TypeError, HTTPException):
            continue


def locations(frames, root):
    # Prefer direct application frames. One fixed product neighbour helps with browser-only stacks.
    frames = sorted(frames, key=lambda item: item["path"].startswith(("tests/", ".github/")))
    selected = [source(root, **frame) for frame in frames[:3]]
    if root != ROOT:
        return selected
    for frame in frames[:1]:
        path = frame["path"]
        if not path.startswith("tests/"):
            continue
        test = (ROOT / path).read_text().splitlines()
        vicinity = " ".join(test[max(0, frame["line"]-12):frame["line"]+4]).lower()
        hints = {"signature": "pdf-signatures", "svg": "svg-text", "workbookpdf": "worksheet-pdf",
                 "manuscriptsearch": "mcp-search", "parsedocumentjson": "json"}
        for hint, name in hints.items():
            if hint in vicinity:
                nearby = module("", name)["locations"][:1]
                selected[1:1] = [{**item, "role": "related-candidate"} for item in nearby]
                break
    return selected


def from_run(number, current, *, replay=False):
    if not re.fullmatch(r"[1-9][0-9]{0,15}", str(number)):
        raise ValueError("Invalid run number")
    run = github(f"actions/runs/{number}")
    if not trusted(run):
        return None
    sha = run["head_sha"]
    # Never load a previous checkout on a privileged event. Replay is always local-only.
    mode = "replay" if replay or sha != current else "failure"
    jobs = github(f"actions/runs/{number}/jobs?filter=latest&per_page=100")["jobs"]
    failed = [j for j in jobs if j["conclusion"] in ("failure", "timed_out", "startup_failure")]
    details, size, frames = set(), 0, []
    kind = "unknown"
    for job in failed[:3]:
        try:
            tail = github(f'actions/jobs/{int(job["id"])}/logs', log=True)
            size += len(tail.encode())
            finding = extract(tail, ROOT)
            frames.extend(finding["frames"])
            details.update(finding["facts"])
            if kind == "unknown":
                kind = finding["kind"]
        except (ValueError, OSError, HTTPException):
            details.add("log-unavailable")
    # Successful runs need only metadata. Ignore service warnings and third-party deprecation notices.
    if not frames:
        for job in (failed or jobs)[:12]:
            try:
                check_id = int(job["check_run_url"].split("/")[-1])
                notes = github(f"check-runs/{check_id}/annotations?per_page=100")
            except (KeyError, ValueError, OSError, HTTPException):
                details.add("annotations-unavailable")
                continue
            for note in notes:
                if note["annotation_level"] not in ("failure", "warning"):
                    continue
                if not failed and note.get("title") != "FellowEra quality":
                    continue
                if source(ROOT, note["path"], note["start_line"]):
                    frames.append({"path": note["path"], "line": note["start_line"]})
                    if kind == "unknown":
                        kind = "quality-finding"
    if not failed and not frames and run["conclusion"] == "success":
        return None
    if kind == "unknown" and run["conclusion"] == "timed_out":
        kind = "timeout"
    if current != sha:
        with TemporaryDirectory() as tmp:
            previous_sources(frames, sha, Path(tmp))
            sites = locations(frames, Path(tmp))
        details.add("historical-source" if any(sites) else "historical-source-unavailable")
    else:
        sites = locations(frames, ROOT)
    for site in sites:
        if not site or site.get("role"):
            continue
        for row in site["snippet"].splitlines():
            if row.startswith(f"{site['line']} ") and ".toBeFocused(" in row:
                details.add("focus-assertion")
    return plan(sha, mode, kind, sorted(details), sites, run=int(number), size=size)


def collect():
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_bytes())
    repo = event["repository"]
    if repo["id"] != REPO_ID or repo["private"] or repo["default_branch"] != "main":
        return None
    sha = os.environ["GITHUB_SHA"]
    if os.environ["GITHUB_EVENT_NAME"] == "workflow_run":
        return from_run(event["workflow_run"]["id"], sha)
    if (os.environ["GITHUB_EVENT_NAME"] != "workflow_dispatch"
            or event["sender"]["id"] != OWNER or event["ref"] != "refs/heads/main"):
        return None
    args = event["inputs"]
    mode = args["mode"]
    if mode in ("synthetic", "pilot"):
        return synthetic(sha, mode)
    if mode == "model-check":
        return plan(sha, mode, mode, [], [])
    if mode == "review":
        return module(sha, args["module"])
    if mode == "replay":
        return from_run(args["run_id"], sha, replay=True)
    raise ValueError("Unknown mode")
