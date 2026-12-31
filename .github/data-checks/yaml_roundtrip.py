"""Check YAML line break equivalence and independently read exported YAML."""

from collections import Counter
from itertools import cycle
import json
from pathlib import Path
import re
import subprocess
import sys

import yaml
from ruamel.yaml import YAML


def convert(inputs):
    requests = "".join(json.dumps({"kind": "yaml", "format": fmt, "source": source}) + "\n"
                       for fmt, source in inputs)
    output = subprocess.run(
        ["node", Path(__file__).with_name("bridge.mjs")], input=requests,
        stdout=subprocess.PIPE, encoding="utf-8", check=True, timeout=45,
    ).stdout
    return map(json.loads, output.rstrip("\n").split("\n"))


def check_legacy():
    # Compare both the native scanner and the pure Python reader on the
    # JSON-compatible part of YAML 1.1. Never load arbitrary user input here.
    samples = {
        "identifiers": "city: 札幌\ncode: 08\nstart: 08:30\ntransfer: 01:23:45\n",
        "paths": "作業: .\npath: ./assets\nalias: &path .\ncopy: *path\n",
        "seats": "seat: E10\ngate: e12\nmore: [e-1, .E+2, E+7, '+.', 'E20']\n",
        "keys": "08: نص\n'8': 窓\nE10: 水\n",
        "numbers": "counts: [0, 0123, 0xFA, 0b101, 1_500, 1:03, 00:01.5, 3.5e-2, 9007199254740993123]\n",
        "flags": "active: yes\nmore: [off, null, '001', '1:20', true, 'yes', 'नमस्ते']\n",
        "comments": "city: 京都 # platform\nactive: yes\n",
    }
    sources = {
        (name, ending): ("%YAML 1.1\n---\n" + body).replace("\n", ending)
        for name, body in samples.items()
        for ending in ["\n", "\r", "\r\n", "\u0085", "\u2028", "\u2029"]
    }
    sources["last emoji", "\n"] = "a" * 1023 + "🦉: last\n"
    sources["all supplementary", "\n"] = "🦉" * 1024 + ": full\n"
    replies = convert(("yaml", source) for source in sources.values())
    for (label, source), result in zip(sources.items(), replies, strict=True):
        expected = yaml.load(source, Loader=yaml.CSafeLoader)
        reference = json.dumps(expected, sort_keys=True)
        assert reference == json.dumps(yaml.safe_load(source), sort_keys=True), label
        assert "value" in result, (label, result)
        assert json.dumps(json.loads(result["value"]), sort_keys=True) == reference, (label, result)
    print(f"libyaml and PyYAML verified {len(sources)} legacy YAML and Unicode key cases.")


def check_block_strings():
    # Keep inferred, whitespace-only EOF cases in the YAML Test Suite. Readers
    # disagree on that corner, so use only unambiguous inputs for this comparison.
    cases = {}
    for indent in ["", "2"]:
        bodies = ["  build", "  build\n  publish  ", "  build\n\n    publish"]
        if indent:
            bodies.extend(["   ", "    \n    ", "     build\n    "])
        for mode in ["|", ">"]:
            for chomp in ["", "-", "+"]:
                header = "script: " + mode + indent + chomp + "\n"
                for body in bodies:
                    for tail in ["", "\n", "\n\n", "\nnext: done"]:
                        source = header + body + tail
                        cases[source] = yaml.load(source, Loader=yaml.CSafeLoader)
    reader = YAML(typ="safe", pure=True)
    replies = convert(("yaml", source) for source in cases)
    for (source, expected), reply in zip(cases.items(), replies, strict=True):
        assert reader.load(source) == expected, (source, expected)
        assert "value" in reply and json.loads(reply["value"]) == expected, (source, expected, reply)
    print(f"libyaml and ruamel.yaml verified {len(cases)} literal and folded block strings.")


def check_breaks(examples):
    # parsers.mjs checks each original against its reference or expected issue.
    # A physical line break change must preserve the entire response, including
    # the exact digits of numbers and the rejection of malformed documents.
    inputs = {}
    counts = Counter()
    for name, case in examples.items():
        source = case["yaml"]
        seen = {source}
        inputs[name, "original"] = ("yaml", source)
        endings = cycle(["\r", "\r\n", "\n"])
        for label, replacement in [("CR", "\r"), ("CRLF", "\r\n"), ("mixed", lambda _, seq=endings: next(seq))]:
            variant = re.sub(r"\r?\n", replacement, source)
            if variant not in seen:
                seen.add(variant)
                inputs[name, label] = ("yaml", variant)
                counts[label] += 1
    assert counts == {"CR": 397, "CRLF": 397, "mixed": 349}, counts
    replies = dict(zip(inputs, convert(inputs.values()), strict=True))
    for (name, label), reply in replies.items():
        assert reply == replies[name, "original"], (name, label, reply, replies[name, "original"])
    print("YAML Test Suite line break variants", dict(counts))


def check_exports(examples):
    # A stream may supply multiple JSON documents. Export each independently
    # and verify that one input still produces exactly one typed document.
    documents = [(name, doc) for name, case in examples.items() if not case["error"]
                 for doc in case["expected"] or []]
    assert len(documents) == 302, len(documents)
    replies = convert(("json", json.dumps(doc)) for _, doc in documents)
    reader = YAML(typ="safe", pure=True)
    for (name, expected), reply in zip(documents, replies, strict=True):
        assert "value" in reply, (name, reply)
        actual = list(reader.load_all(reply["value"]))
        # Plain Python equality would accept True for 1 and False for 0.
        assert json.dumps(actual, sort_keys=True) == json.dumps([expected], sort_keys=True), (name, expected, actual)
    print(f"ruamel.yaml verified {len(documents)} JSON-to-YAML exports from the YAML Test Suite.")


if __name__ == "__main__":
    fixtures = json.loads(subprocess.check_output(
        [sys.executable, "-I", Path(__file__).with_name("yaml_examples.py"), sys.argv[1]], timeout=20,
    ))
    check_legacy()
    check_block_strings()
    check_exports(fixtures)
    check_breaks(fixtures)
