"""Compare JSON and JSON Lines transcript pages to exact Python string grouping."""

import json
import subprocess
from pathlib import Path

PREFIX = "Reviewer".ljust(60, "-")
LABEL = PREFIX[:-1]
LONG = "reader." + "z" * 16384
CASES = {
    "ordinary": ["user", "human", "Reviewer", "reviewer", "__proto__", "constructor", "tool", "analyst δ", "assistant"],
    "prefix": [PREFIX, PREFIX + "A", PREFIX + "B", PREFIX + "A"],
    "cluster": ["system", "systeme" + "\u0301" * 64, LABEL, LABEL + "👩🏽‍🔬", LABEL + "é"],
    "paging": [PREFIX + ("A" if i % 5 else "B") for i in range(41)],
    "paging-control": ["auditor" if i % 5 else "user" for i in range(41)],
    "limit": [f"author-{i}" for i in range(35)] + [LONG],
    "huge": [LONG[:60], LONG, LONG + "x", LONG + "x"],
}


def message(role, index):
    text = f"post-{index}"
    return [
        {"role": role, "content": text},
        {"from": role, "value": text},
        {"message": {"role": role, "content": text}},
    ][index % 3]


probes = [
    {
        "name": name,
        "messages": [message(role, i) for i, role in enumerate(roles)],
        "filters": list(dict.fromkeys(roles)),
    }
    for name, roles in CASES.items()
]
count = 0
for flags in ([], ["--fallback"]):
    runs = json.loads(subprocess.check_output(
        ["node", Path(__file__).with_suffix(".mjs"), *flags], text=True, input=json.dumps(probes), timeout=30
    ))
    assert len(runs) == 2 * len(CASES)
    assert {(r["name"], r["kind"]) for r in runs} == {(n, k) for n in CASES for k in ("json", "lines")}
    for run in runs:
        roles = CASES[run["name"]]
        filters = list(dict.fromkeys(roles))
        assert run["options"] == min(32, len(filters)), run["name"]
        for chosen, sample in zip(["", *filters, *filters[:32]], run["samples"], strict=True):
            expected = [[i, f"post-{i}"] for i, role in enumerate(roles) if not chosen or role == chosen]
            assert sample["totals"] == [len(expected)] * 2
            assert sample["sizes"] == [len(expected[:30]), len(expected[30:])]
            assert sample["rows"] == expected, (run["kind"], run["name"])
            count += 1
print(f"Verified {count} transcript selections with native and fallback text segmentation.")
