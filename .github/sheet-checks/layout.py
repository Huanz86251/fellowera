"""Follow one native XLSX edit through formula invalidation, rules and printed pages."""

import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from xml.etree import ElementTree
from zipfile import ZipFile

import xlsxwriter
from python_calamine import CalamineWorkbook


def create(path):
    with xlsxwriter.Workbook(path) as book:
        sheet = book.add_worksheet("Tests, O'Brien")
        sheet.set_column("A:D", 16)
        sheet.write_row("A1", ["Station", "Units", "Pass", "Double"])
        sheet.write_row("A2", ["North", 25])
        sheet.write_formula("C2", "=B2>=30", None, False)
        sheet.write_formula("D2", "=B2*Factor", None, 50)
        sheet.write_row("A3", ["HiddenRow", 0])
        sheet.set_row(2, None, None, {"hidden": True})
        sheet.write_row("A4", ["Baseline", 9, False])
        sheet.write_row("A5", ["South", 18, True])
        sheet.write("A8", "EndMarker")
        sheet.write("A9", "OutsideArea")
        sheet.write("E1", "ExtraColumn")
        sheet.data_validation("B2:B8", {"validate": "integer", "criteria": "between", "minimum": 0, "maximum": 100})
        sheet.freeze_panes(1, 1)
        sheet.print_area("A1:D8")
        sheet.repeat_rows(0)
        sheet.repeat_columns(0)
        sheet.set_h_pagebreaks([4])
        book.define_name("Factor", "=2")
        internal = book.add_worksheet("Internal")
        internal.write("A1", "HiddenSheet")
        internal.hide()


def rules(path):
    with ZipFile(path) as archive:
        sheet = ElementTree.fromstring(archive.read("xl/worksheets/sheet1.xml"))
        workbook = ElementTree.fromstring(archive.read("xl/workbook.xml"))
    rule, = sheet.findall(".//{*}dataValidation")
    assert rule.get("type") == "whole" and rule.get("sqref") == "B2:B8"
    assert [child.text for child in rule] == ["0", "100"]
    assert sheet.find(".//{*}pane").get("topLeftCell") == "B2"
    assert sheet.find(".//{*}row[@r='3']").get("hidden") == "1"
    assert workbook.find(".//{*}sheet[@name='Internal']").get("state") == "hidden"
    assert workbook.find(".//{*}definedName[@name='Factor']").text == "2"


def desktop(work, edited):
    output = work / "calc"
    output.mkdir()
    for extension in ("fods", "pdf", "xlsx"):
        subprocess.run([
            "soffice", "-env:UserInstallation=" + (work / "profile").as_uri(), "--headless", "--norestore",
            "--convert-to", extension, "--outdir", output, edited,
        ], check=True, timeout=90)
    # Inspect Calc's interpretation, including the cells bound to the rule.
    table = "{urn:oasis:names:tc:opendocument:xmlns:table:1.0}"
    office = "{urn:oasis:names:tc:opendocument:xmlns:office:1.0}"
    doc = ElementTree.parse(output / "edited.fods")
    rule, = doc.findall(".//" + table + "content-validation")
    condition = rule.attrib[table + "condition"].replace(" ", "")
    assert "cell-content-is-whole-number()" in condition and "cell-content-is-between(0,100)" in condition, condition
    assigned = [cell for cell in doc.iter(table + "table-cell")
                if cell.get(table + "content-validation-name") == rule.attrib[table + "name"]]
    assert assigned[0].get(office + "value") == "32"
    text = subprocess.check_output(["pdftotext", "-layout", output / "edited.pdf", "-"], timeout=15).decode()
    pages = [" ".join(page.split()) for page in text.split("\f") if page.strip()]
    assert len(pages) == 2 and all("Station" in page for page in pages), pages
    assert "North" in pages[0] and "32" in pages[0] and "64" in pages[0] and "Baseline" in pages[0], pages
    assert "South" in pages[1] and "EndMarker" in pages[1] and "North" not in pages[1], pages
    assert not any(word in text for word in ("HiddenRow", "HiddenSheet", "OutsideArea", "ExtraColumn")), pages
    subprocess.run(["node", ".github/sheet-checks/layout.mjs", output / "edited.xlsx"], check=True, timeout=30)
    print("Calc verified the input rule, both recalculated formulas, repeated titles and two printed pages.")


def main():
    with TemporaryDirectory() as directory:
        work = Path(directory)
        source = work / "original.xlsx"
        edited = work / "edited.xlsx"
        create(source)
        rules(source)
        subprocess.run(["node", ".github/sheet-checks/layout.mjs", source, edited], check=True, timeout=30)
        rules(edited)
        with CalamineWorkbook.from_path(edited) as book:
            rows = book.get_sheet_by_index(0).to_python()
            assert rows[1][:4] == ["North", 32, "", ""], rows[1]
            assert rows[3][2] is False and rows[4][2] is True
        print("Native save retained print layout, validation, panes and hidden data. Only formula results were cleared.")
        if os.environ.get("STRATA_OFFICE_RENDER") == "1":
            desktop(work, edited)


if __name__ == "__main__":
    main()
