"""Compare embedded drawing tables with the visible source cells after save and reopen."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from xml.etree import ElementTree
from zipfile import ZipFile

import xlrd
import xlsxwriter

VISIBLE = [
    ["Review", "Notes", "Status"],
    ["Card A", "Label" + "a" * 506 + "👩🏽‍🔬 ends", "0017"],
    ["Card B", "A" * 32764 + "END", "é"],
    ["Card C", " next  line\tend", "_x0041_"],
    ["Card D", " +22", "=View!C2"],
    ["Card E", "007", ""],
]


def fixture(path):
    with xlsxwriter.Workbook(path) as book:
        internal = book.add_worksheet("Internal")
        sheet = book.add_worksheet("View")
        archive = book.add_worksheet("Archive")
        sheet.activate()
        internal.hide()
        archive.very_hidden()
        sheet.set_column("C:C", 25, None, {"hidden": True})
        sheet.set_row(18, None, None, {"hidden": True})
        sheet.write_string("B19", "HiddenRow")
        sheet.merge_range("D24:E24", "007")
        for i, (card, notes, status) in enumerate(VISIBLE):
            row = 17 + i + int(i > 0)
            # Keep a stored value underneath the merge to catch accidental disclosure.
            for col, value in enumerate((card, "HiddenColumn", notes, status or "Covered"), 1):
                assert sheet.write_string(row, col, value) == 0


def legacy(path):
    subprocess.run([
        "soffice", "-env:UserInstallation=" + (path.parent / "profile").as_uri(), "--headless", "--norestore",
        "--convert-to", "xls", "--outdir", path.parent, path,
    ], check=True, timeout=90)
    target = path.with_suffix(".xls")
    with xlrd.open_workbook(target, formatting_info=True) as book:
        assert [sheet.name for sheet in book.sheets() if not sheet.visibility] == ["View"]
        sheet = book.sheet_by_name("View")
        assert sheet.rowinfo_map[18].hidden and sheet.colinfo_map[2].hidden
        assert (23, 24, 3, 5) in sheet.merged_cells
        values = [[sheet.cell_value(r, c) for c in (1, 3, 4)] for r in range(17, 24) if r != 18]
        values[-1][-1] = ""  # xlrd returns stored values even for covered cells.
        assert values == VISIBLE
    return target


def check(path):
    subprocess.run(["node", ".github/sheet-checks/visible.mjs", path], check=True, timeout=30)
    cells = ElementTree.parse(str(path) + ".drawio").findall(".//mxCell")
    rows = [row.get("id") for row in cells if "shape=tableRow;" in row.get("style", "")]
    assert [[c.get("value", "") for c in cells if c.get("parent") == row] for row in rows] == VISIBLE
    with ZipFile(str(path) + ".pptx") as deck:
        table = ElementTree.fromstring(deck.read("ppt/slides/slide1.xml")).find(".//{*}tbl")
        assert [["".join(t.text or "" for t in cell.iterfind(".//{*}t")) for cell in row.findall("{*}tc")]
                for row in table.findall("{*}tr")[1:]] == VISIBLE
    print(f"Verified all visible {path.suffix} cells in draw.io and PowerPoint after reopening the drawing.")


with TemporaryDirectory() as work:
    source = Path(work) / "visible.xlsx"
    fixture(source)
    check(source)
    if os.environ.get("STRATA_OFFICE_RENDER") == "1":
        check(legacy(source))
