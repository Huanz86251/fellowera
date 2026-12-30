"""Check JSON duplicate-key diagnostics without loading the source into a dictionary."""

from itertools import product
import json
from pathlib import Path
import sqlite3
import subprocess


def cases(db):
    samples = [
        '[]', '{}', '["a"]', '{"0":"a"}', '[null,false]', '{"0":null,"1":false}',
        '123', '{"value":"123","isLosslessNumber":true}', 'true', '1', 'null', '"123"',
    ]
    # SQLite preserves both occurrences, even when the second key uses a Unicode escape.
    # The pairs below use one fixed spelling per value, including the order of object fields.
    for left, right in product(samples, repeat=2):
        source = '{"slot":' + left + ',"sl\\u006ft":' + right + '}'
        rows = db.execute("SELECT key, type, value FROM json_each(?) ORDER BY id", (source,)).fetchall()
        assert [row[0] for row in rows] == ["slot", "slot"], (source, rows)
        conflict = rows[0] != rows[1]
        yield {"source": source, "conflict": conflict, "last": right}
        # A competing value can differ only in the shape of a nested field.
        yield {"source": '{"slot":{"data":[' + left + ']},"slot":{"data":[' + right + ']}}',
               "conflict": conflict, "last": '{"data":[' + right + ']}'}


def main():
    db = sqlite3.connect(":memory:")
    try:
        samples = list(cases(db))
    finally:
        db.close()
    subprocess.run(["node", Path(__file__).with_suffix(".mjs")], input=json.dumps(samples),
                   text=True, check=True, timeout=30)
    print(f"SQLite JSON1 verified {len(samples)} duplicate pairs through JSON intake and YAML conversion.")


if __name__ == "__main__":
    main()
