"""Read exported records by name to detect columns that silently overwrite each other."""

from base64 import b64decode
from codecs import BOM_UTF8
import csv
from io import BytesIO, StringIO
from itertools import product
import json
from pathlib import Path
import subprocess

from openpyxl import load_workbook


def examples():
    for sign, stem, reverse in product(["+", "=", "-", "@", "\t", " ="], ["Tax", 'Cost, "net"', "Café;総額"], [False, True]):
        name = sign + stem
        literal = "'" + name
        fields = [(name, literal + "_4"), (literal, literal)]
        if reverse:
            fields.reverse()
        fields.extend([(literal.upper() + "_2", literal.upper() + "_2"), (name + "_3", literal + "_3")])
        rows = []
        expected = []
        for i in range(2):
            data = {"ID": f"000{i}", "Notes": 'Lake\n"North"\t1', "Code": "+sample"}
            saved = {**data, "Code": "'+sample"}
            for j, (key, final) in enumerate(fields):
                data[key] = saved[final] = f"value {i}.{j}"
            rows.append(data)
            expected.append(saved)
        yield rows, expected


def main():
    cases = list(examples())
    output = subprocess.check_output(
        ["node", Path(__file__).with_suffix(".mjs")], input=json.dumps([rows for rows, _ in cases]).encode(), timeout=45,
    ).splitlines()
    assert len(output) == len(cases) * 2
    for i, line in enumerate(output):
        rows, expected = cases[i // 2]
        files = json.loads(line)
        sheet = load_workbook(BytesIO(b64decode(files["native"]))).active
        assert list(sheet.values) == [tuple(rows[0]), *(tuple(row.values()) for row in rows)], i
        assert all(cell.data_type == "s" for row in sheet for cell in row), i
        for kind in ["direct", "csv", "tsv"]:
            data = b64decode(files[kind])
            assert data.startswith(BOM_UTF8), (i, kind)
            stream = StringIO(data.decode("utf-8-sig"), newline="")
            reader = csv.DictReader(stream, delimiter="\t" if kind == "tsv" else ",", strict=True)
            assert reader.fieldnames == list(expected[0]), (i, kind, reader.fieldnames)
            assert list(reader) == expected, (i, kind)
    print(f"Verified {len(output)} native workbooks and {len(output) * 3} named CSV and TSV imports.")


if __name__ == "__main__":
    main()
