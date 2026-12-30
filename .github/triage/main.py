"""Trusted entry point. Invoke with python3 -I -S, without installing repository dependencies."""

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import assistant
from collect import collect
from policy import cutoff, decide


DIRECTORY = Path("triage-output")


def output(name, value):
    if "\n" in value or "\r" in value:
        raise ValueError("Invalid workflow output")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as stream:
        print(name + "=" + value, file=stream)


def write_report(plan, status, directory, *, answer=None, usage=None, attempted=False):
    directory.mkdir(exist_ok=True)
    sites = [{k: v for k, v in item.items() if k != "snippet"} for item in plan["locations"]]
    report = {**plan, "locations": sites, "status": status, "model": assistant.MODEL if attempted else None,
              "api_attempts": int(attempted), "usage": usage, "analysis": answer}
    md = ["# FellowEra CI analysis", "", f"**{status}** · `{plan['sha'][:12]}` · {plan['kind']}", ""]
    if plan["source_run"]:
        md += [f"Source run {plan['source_run']}.", ""]
    if status == "offline-example":
        md += ["Synthetic example with a fixed response. No model was called.", ""]
    elif status == "model-visible":
        md += ["The model metadata endpoint responded. Billing and generation access remain unverified.", ""]
    elif status == "replay":
        md += ["Offline replay. Any listed locations refer to the failing revision.", ""]
    elif status == "credit-gate-closed":
        md += ["Offline evidence only. The credit window is missing, expired or closed for this mode.", ""]
    elif status == "evidence-only":
        md += ["Preliminary evidence. Prefer the final analysis artifact if available.", ""]
    elif status == "reserved":
        md += ["A reservation was recorded. Treat any interrupted request as spent.", ""]
    elif not answer:
        md += ["No model diagnosis. Review the status above before investigating.", ""]
    if plan["signals"]:
        md += ["Observed signals include " + ", ".join(plan["signals"]) + ".", ""]
    for index, site in enumerate(sites):
        mark = " (primary)" if answer and answer["location"] == index else ""
        if site.get("role") == "related-candidate":
            mark += " (related candidate, outside the stack)"
        md.append(f"- `{site['path']}:{site['line']}` · `{site['function'] or 'unknown'}`{mark}")
    if not answer and "focus-assertion" in plan["signals"]:
        md += ["", "Check whether the previous action finished and the new element appeared before checking focus.", ""]
    elif not answer and plan["kind"] in ("timeout", "assertion", "hook-dependency", "type"):
        md += ["", {
            "timeout": "Check the first wait condition and its prerequisites before raising any time limit.",
            "assertion": "Compare the failing input with the nearest passing boundary and verify the intended result.",
            "hook-dependency": "Check which captured value can change between renders. Test that change without remounting.",
            "type": "Trace the unexpected type back to its first conversion and test a valid input alongside it.",
        }[plan["kind"]], ""]
    if answer:
        md.extend(["", "## Suggested diagnosis", "", f"Confidence is {answer['confidence']}. Verify before editing.", ""])
        for field in assistant.FIELDS:
            md += [f"**{field.title()}**  ", answer[field], ""]
    if usage:
        md.append(f"Input {usage['input_tokens']} tokens · output {usage['output_tokens']} tokens.")
    if status != "reserved":
        md.append(f"\nGeneration attempts {int(attempted)} in this report. No repository changes.")
    (directory / "report.md").write_text("\n".join(md) + "\n")
    (directory / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=True) + "\n")


def prepare(plan, grant, directory):
    status = decide(plan, grant, datetime.now(timezone.utc))
    output("fingerprint", plan["fingerprint"])
    output("status", status)
    if status == "reserve":
        # The claim is uploaded before sending. Even a lost response uses the reservation.
        assistant.request_bytes(plan["kind"], plan["signals"], plan["locations"])
        Path("claim.txt").write_text(plan["fingerprint"] + "\n")
        write_report(plan, "reserved", directory)
    elif status == "synthetic":
        response = assistant.example_response()
        answer, _ = assistant.validate(response, len(plan["locations"]))
        write_report(plan, "offline-example", directory, answer=answer)
    else:
        write_report(plan, status, directory)


def analyze(plan, grant, directory):
    if plan["mode"] == "model-check":
        status, _ = assistant.openai()
        write_report(plan, status, directory)
        print("Model metadata check", status)
        return
    if (not cutoff(grant, plan["mode"], datetime.now(timezone.utc)) or not os.environ.get("CLAIM_ID", "").isdigit()
            or Path("claim.txt").read_text().strip() != plan["fingerprint"]):
        write_report(plan, "reservation-rejected", directory)
        return
    body = assistant.request_bytes(plan["kind"], plan["signals"], plan["locations"])
    status, data = assistant.openai(body)
    if status != "received":
        write_report(plan, status, directory, attempted=status != "key-unavailable")
        return
    try:
        answer, usage = assistant.validate(data, len(plan["locations"]))
    except (ValueError, AttributeError, KeyError, TypeError, IndexError):
        write_report(plan, "response-rejected", directory, attempted=True)
        return
    status = "analyzed"
    if plan["mode"] == "pilot":
        text = (answer["cause"] + " " + answer["fix"]).lower()
        if answer["confidence"] not in ("high", "medium") or not any(
                phrase in text for phrase in ("inclusive", "off by one", "off-by-one", "add one", "plus one", "+ 1")):
            status = "pilot-needs-review"
        else:
            status = "pilot-candidate"
    write_report(plan, status, directory, answer=answer, usage=usage, attempted=True)
    if status == "pilot-candidate":
        output("pilot", "true")


def stage(plan, grant, directory):
    # Record evidence before the shared queue. GitHub can replace a pending job in a burst.
    mode = plan["mode"]
    if mode == "model-check" or (plan["locations"] and cutoff(grant, mode, datetime.now(timezone.utc))):
        output("plan", assistant.compact(plan))
        if mode == "model-check":
            return
        write_report(plan, "evidence-only", directory)
    else:
        prepare(plan, grant, directory)
    output("saved", "true")


def main():
    operation = sys.argv[1]
    grant = os.environ.get("GRANT", "")
    if operation == "collect":
        plan = collect()
        if plan:
            stage(plan, grant, DIRECTORY)
        return
    plan = json.loads(os.environ["PLAN"])
    directory = DIRECTORY
    if operation == "prepare":
        prepare(plan, grant, directory)
    elif operation == "analyze":
        analyze(plan, grant, directory)
    else:
        raise ValueError("Unknown operation")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # A traceback could contain a signed redirect, local path, untrusted text or headers.
        sys.exit("Triage stopped safely. Check trusted configuration and local tests.")
