"""Check exact numeric tokens, stable ordering and large filter boundaries independently."""

from decimal import Decimal
from itertools import product
import json
from pathlib import Path
import random
import subprocess


def samples():
    positive = [
        "0", "0.0", "0e+400", "1e-1000000", "1e-309", "1e-0000001", "0.1", "0.100000000000000001",
        "9007199254740992", "9007199254740993", "9007199254740993.0", "9007199254740994",
        "1e400", "1.0001e-1000000000000000", "1e999999999999995", "0.0001e999999999999999",
        "1e1000000000000000", "0e1000000000000000",
    ]
    values = positive + ["-" + n for n in positive]
    rng = random.Random(3132)
    for _ in range(130):
        v, exp = rng.randrange(1, 10**21), rng.randrange(-500, 501)
        # Equal numbers in three distinct spellings must retain their source order.
        values.extend([f"{v}e{exp}", f"{v}.0E{exp}", f"{v}0e{exp - 1}"])
    rng.shuffle(values)
    return values


def token(raw):
    # A tuple distinguishes actual numbers from quoted text in either export.
    return ("number", raw)


def load(text):
    return json.loads(text, parse_float=token, parse_int=token)


def main():
    values = samples()
    minimum = "9007199254740993"
    outputs = subprocess.check_output(
        ["node", Path(__file__).with_suffix(".mjs")], text=True, timeout=30,
        input=json.dumps({"values": values, "minimum": minimum}),
    )
    expected = set(product(("jsonl", "json"), (False, True), (False, True), ("jsonl", "json")))
    for line in outputs.splitlines():
        case = json.loads(line)
        key = case["input"], case["bounded"], case["desc"], case["format"]
        expected.remove(key)
        text = case["text"]
        rows = load(text) if case["format"] == "json" else [load(row) for row in text.splitlines()]
        source = [i for i, n in enumerate(values) if not case["bounded"] or Decimal(n) >= Decimal(minimum)]
        order = sorted(source, key=lambda i: Decimal(values[i]), reverse=case["desc"])
        for row, index in zip(rows, order, strict=True):
            wanted = {"id": str(index), "score": token(values[index]), "note": "ready"}
            assert row == wanted, (key, row, wanted)
    assert not expected, expected
    print(f"Decimal verified {len(values)} inputs across 16 filtered and sorted JSON and JSONL exports.")


if __name__ == "__main__":
    main()
