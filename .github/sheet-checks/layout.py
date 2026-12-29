"""Follow one native XLSX edit through formula invalidation, rules and printed pages."""

import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from xml.etree import ElementTree
from zipfile import ZipFile

import xlrd
import xlsxwriter
from python_calamine import CalamineWorkbook


EXCLUDED = ("HiddenRow", "HiddenSheet", "HiddenColumn", "OutsideArea", "ExtraColumn")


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
        sheet.set_column("E:E", 16, None, {"hidden": True})
        sheet.write("E1", "HiddenColumn")
        sheet.write("F1", "ExtraColumn")
        sheet.data_validation("B2:B8", {"validate": "integer", "criteria": "between", "minimum": 0, "maximum": 100})
        sheet.freeze_panes(1, 1)
        sheet.print_area("A1:E8")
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


def slides(workbook):
    with ZipFile(str(workbook) + ".pptx") as deck:
        parts = [path for path in deck.namelist() if path.startswith("ppt/slides/slide") and path.endswith(".xml")]
        assert len(parts) == 2, parts
        tables = [ElementTree.fromstring(deck.read(path)).find(".//{*}tbl") for path in sorted(parts)]
        pages = [[cell.text for cell in table.iterfind(".//{*}t")] for table in tables]
        assert all("Station" in page for page in pages), pages
        assert "North" in pages[0] and "Baseline" in pages[0] and "South" not in pages[0], pages
        assert "South" in pages[1] and "EndMarker" in pages[1] and "North" not in pages[1], pages
        for part in deck.namelist():
            if part.endswith(".xml"):
                data = deck.read(part)
                assert not any(word.encode() in data for word in EXCLUDED), (part, pages)
        return [[["".join(item.text or "" for item in cell.iterfind(".//{*}t")) for cell in row.findall("{*}tc")]
                 for row in table.findall("{*}tr")] for table in tables]


def legacy(path):
    # Calc writes BIFF8 row/column flags independently of the SheetJS reader.
    with xlrd.open_workbook(path, formatting_info=True) as book:
        sheet = book.sheet_by_index(0)
        rows = [r for r in range(8) if not getattr(sheet.rowinfo_map.get(r), "hidden", False)]
        columns = [c for c in range(5) if not getattr(sheet.colinfo_map.get(c), "hidden", False)]
        assert rows == [0, 1, 3, 4, 5, 6, 7] and columns == [0, 1, 2, 3]

        def text(row, column):
            cell = sheet.cell(row, column)
            if cell.ctype == xlrd.XL_CELL_BOOLEAN:
                return "TRUE" if cell.value else "FALSE"
            if cell.ctype == xlrd.XL_CELL_NUMBER:
                # Calc may write a numeric result with literal positive, negative and zero labels.
                fmt = book.format_map[book.xf_list[cell.xf_index].format_key].format_str
                if fmt == '"TRUE";"TRUE";"FALSE"':
                    return "TRUE" if cell.value else "FALSE"
                assert cell.value.is_integer()
                return str(int(cell.value))
            return cell.value

        expected = [[text(row, column) for column in columns] for row in rows]
    subprocess.run(["node", ".github/sheet-checks/layout.mjs", path], check=True, timeout=30)
    actual = slides(path)
    assert actual == [expected[:3], [expected[0], *expected[3:]]], (actual, expected)
    print("xlrd verified every visible cell, order and repeated header on two slides from an Excel 97 file.")


def desktop(work, edited):
    output = work / "calc"
    output.mkdir()

    def convert(source, extension):
        subprocess.run([
            "soffice", "-env:UserInstallation=" + (work / "profile").as_uri(), "--headless", "--norestore",
            "--convert-to", extension, "--outdir", output, source,
        ], check=True, timeout=90)

    def printed_pages(path):
        text = subprocess.check_output(["pdftotext", "-layout", path, "-"], timeout=15).decode()
        assert not any(word in text for word in EXCLUDED), text
        return [" ".join(page.split()) for page in text.split("\f") if page.strip()]

    for extension in ("fods", "pdf", "xlsx", "xls"):
        convert(edited, extension)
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
    pages = printed_pages(output / "edited.pdf")
    assert len(pages) == 2 and all("Station" in page for page in pages), pages
    assert "North" in pages[0] and "32" in pages[0] and "64" in pages[0] and "Baseline" in pages[0], pages
    assert "South" in pages[1] and "EndMarker" in pages[1] and "North" not in pages[1], pages
    subprocess.run(["node", ".github/sheet-checks/layout.mjs", output / "edited.xlsx"], check=True, timeout=30)
    slides(output / "edited.xlsx")
    legacy(output / "edited.xls")
    # Impress adds a sheet/range caption above each table. Compare the visible
    # table content to Calc's own printout, including order and page boundaries.
    convert(output / "edited.xls.pptx", "pdf")
    rendered = printed_pages(output / "edited.xls.pdf")
    for original, slide in zip(pages, rendered, strict=True):
        assert slide.endswith(original), (original, slide)
    print("Impress verified both rendered slide tables against the original Calc printout.")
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
        slides(source)
        slides(edited)
        with CalamineWorkbook.from_path(edited) as book:
            rows = book.get_sheet_by_index(0).to_python()
            assert rows[1][:4] == ["North", 32, "", ""], rows[1]
            assert rows[3][2] is False and rows[4][2] is True
        print("Native save retained print layout, validation, panes and hidden data. Only formula results were cleared.")
        if os.environ.get("STRATA_OFFICE_RENDER") == "1":
            desktop(work, edited)


if __name__ == "__main__":
    main()
