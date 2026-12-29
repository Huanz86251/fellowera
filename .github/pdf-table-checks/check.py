"""Check tagged table repairs with pdfplumber, independently of the application reader."""

from base64 import b64decode
from io import BytesIO
import json
from pathlib import Path
import subprocess

import pdfplumber


def read_table(data):
    with pdfplumber.open(BytesIO(b64decode(data, validate=True))) as pdf:
        assert len(pdf.pages) == 2
        [document] = pdf.structure_tree
        [table] = [node for node in document["children"] if node["type"] == "Table"]
        assert [part["type"] for part in table["children"]] == ["THead", "TBody"]
        rows = [row for part in table["children"] for row in part["children"]]
        assert [len(row["children"]) for row in rows] == [2, 3, 2]
        cells, scopes, links = [], {}, {}
        for row in rows:
            assert row["type"] == "TR"
            for cell in row["children"]:
                page = pdf.pages[cell["page_number"] - 1]
                [mcid] = cell["mcids"]
                # Marked content identifiers are local to a page. Page two reuses one from page one.
                text = "".join(c["text"] for c in page.chars if c.get("mcid") == mcid)
                attrs = cell["attributes"]
                cells.append((text, page.page_number, cell["type"], cell.get("id"),
                              attrs.get("RowSpan", 1), attrs.get("ColSpan", 1)))
                if "Scope" in attrs:
                    scopes[text] = attrs["Scope"]
                if "Headers" in attrs:
                    links[text] = attrs["Headers"]
        return cells, scopes, links


def check():
    command = ["node", Path(__file__).with_suffix(".mjs")]
    samples = json.loads(subprocess.check_output(command, timeout=30))
    cells = [
        ("Route label", 1, "TH", None, 1, 1),
        ("Daily totals", 1, "TH", "period-header", 1, 2),
        ("Route 77", 1, "TH", "route-header", 2, 1),
        ("00047", 1, "TD", None, 1, 1),
        ("122", 1, "TD", None, 1, 1),
        ("00105", 2, "TD", None, 1, 1),
        ("190", 2, "TD", None, 1, 1),
    ]
    # These references must preserve the two different byte encodings used by the fixture.
    route = b"\xfe\xff" + "route-header".encode("utf-16-be")
    headers = [route, b"period-header"]
    scopes = {"Route label": "Column", "Daily totals": "Column", "Route 77": "Row"}
    links = {"00047": headers, "00105": headers}
    before = read_table(samples["before"])
    assert before == (cells, {}, {"00047": [b"missing-header"], "00105": headers}), before
    after = read_table(samples["after"])
    assert after == (cells, scopes, links), after

    # Check the precise defect in each negative control. An unreadable PDF must fail the test.
    wrong_scope = read_table(samples["wrongScope"])
    assert wrong_scope == (cells, {**scopes, "Route 77": "Column"}, links), wrong_scope
    missing_link = read_table(samples["missingLink"])
    assert missing_link == (cells, scopes, {**links, "00047": [route]}), missing_link
    assert wrong_scope != after and missing_link != after
    print("pdfplumber verified seven cells across two pages, three scopes and both header links.")
    print("Detected a swapped row scope and a missing column link in separate repaired copies.")


if __name__ == "__main__":
    check()
