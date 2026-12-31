"""Compare JSON Schema calendar assertions and inferred formats with Python's datetime."""

from datetime import datetime
from itertools import product
import json
from pathlib import Path
import subprocess


def samples():
    # Use fixed-width fields and colon-delimited offsets. strptime is more
    # permissive about padding. Its calendar cannot represent leap seconds.
    for year, month, day in product((1900, 2000, 2024, 2100), range(14), (0, 1, 28, 29, 30, 31, 32)):
        date = f"{year}-{month:02}-{day:02}"
        yield "date", date, "%Y-%m-%d"
        yield "date-time", date + "T00:00:00Z", "%Y-%m-%dT%H:%M:%S%z"
    for hour, minute, second, offset in product(
        ("00", "23", "24"), ("00", "59", "60"), ("00", "59", "61"),
        ("Z", "z", "+00:00", "-00:00", "+05:45", "-23:59", "+24:00", "-00:60", ""),
    ):
        clock = f"{hour}:{minute}:{second}{offset}"
        yield "time", clock, "%H:%M:%S%z"
        yield "date-time", "2024-02-29t" + clock, "%Y-%m-%dT%H:%M:%S%z"
    for delimiter in [*map(chr, range(128)), "\u00a0", "\u2002", "\u2028", "\u2029", "\ufeff"]:
        yield "date-time", f"2024-02-29{delimiter}17:09:08.123456-03:30", "%Y-%m-%dT%H:%M:%S.%f%z"


def cases():
    for kind, value, pattern in samples():
        try:
            datetime.strptime(value.upper(), pattern)
            valid = True
        except ValueError:
            valid = False
        yield {"kind": "schema", "schema": {"format": kind}, "data": value}, valid
        # Time alone is not an inferred format in the workbench.
        if kind != "time":
            yield {"kind": "infer", "rows": [json.dumps(value)]}, kind if valid else None


def main():
    requests = list(cases())
    assert len(requests) == 2563, len(requests)
    assert sum(expected is True for _, expected in requests) == 526
    source = "".join(json.dumps(query) + "\n" for query, _ in requests)
    output = subprocess.run(
        ["node", Path(__file__).with_name("bridge.mjs")], input=source, text=True,
        stdout=subprocess.PIPE, check=True, timeout=30,
    )
    for (query, expected), raw in zip(requests, output.stdout.splitlines(), strict=True):
        result = json.loads(raw)["value"]
        actual = result.get("format") if query["kind"] == "infer" else result
        assert actual == expected, (query, expected, actual)
    print(f"Python datetime verified {len(requests)} date, time and timestamp assertions and inferred formats.")


if __name__ == "__main__":
    main()
