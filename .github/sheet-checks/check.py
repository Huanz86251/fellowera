"""Build real workbooks independently, then read the app's JSON, JSONL, CSV and edited XLSX outputs."""

import csv
from datetime import date, datetime, timedelta
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from xml.etree import ElementTree
from zipfile import ZipFile

import xlsxwriter
from python_calamine import CalamineWorkbook, SheetVisibleEnum


def workbook(path, epoch, inline):
    columns = ["Instant", "Date", "Time", "Price", "Label", "In stock", "Total"]
    labels = ["  Café & 東京\nA\t🧪 < >  ", "_x0041_", "0012", 'Line 1, "quoted"\r\nLine 2', "", "مخزون"]
    expected = [columns]
    display = [columns]
    with xlsxwriter.Workbook(path, {"date_1904": epoch, "constant_memory": inline}) as output:
        hidden = output.add_worksheet("Notes")
        hidden.write_string(0, 0, "Hidden worksheet")
        hidden.write_formula(0, 1, "='Orders & 比較'!D2*2", None, 2470.5)
        hidden.write_string(0, 2, "Keep")
        sheet = output.add_worksheet("Orders & 比較")
        sheet.activate()
        hidden.hide()
        timestamp = output.add_format({"num_format": "yyyy-mm-dd hh:mm:ss.000"})
        date = output.add_format({"num_format": "yyyy-mm-dd"})
        clock = output.add_format({"num_format": "hh:mm:ss.000"})
        money = output.add_format({"num_format": "#,##0.00"})
        sheet.write_row(0, 0, columns)
        for i, text in enumerate(labels, 1):
            instant = datetime(2024, 2, 29, 12, 34, 56, 794000) + timedelta(milliseconds=i)
            price = 1234.25 + i
            flag = i % 2 == 1
            sheet.write_datetime(i, 0, instant, timestamp)
            sheet.write_datetime(i, 1, instant.date(), date)
            sheet.write_datetime(i, 2, instant.time(), clock)
            sheet.write_number(i, 3, price, money)
            sheet.write_string(i, 4, text)
            sheet.write_boolean(i, 5, flag)
            sheet.write_formula(i, 6, f"=D{i + 1}*2", money, price * 2)
            when = instant.isoformat(timespec="milliseconds")
            expected.append([when, when[:10], when[11:], price, text, flag, price * 2])
            display.append([when.replace("T", " "), when[:10], when[11:], f"{price:,.2f}", text,
                            str(flag).upper(), f"{price * 2:,.2f}"])
        sheet.merge_range("A8:C8", "End of orders")
        # One extra microsecond must not be silently rounded to the displayed millisecond.
        sheet.write_datetime(8, 0, datetime(2024, 2, 29, 12, 34, 56, 800001), timestamp)
    submillisecond = 43889.52426851853 if epoch else 45351.52426851853
    expected.extend([["End of orders"] + [None] * 6, [submillisecond] + [None] * 6])
    display.extend([["End of orders"] + [""] * 6, ["2024-02-29 12:34:56.800"] + [""] * 6])
    return expected, display


def read_native(path):
    with CalamineWorkbook.from_path(str(path)) as book:
        assert [(s.name, s.visible) for s in book.sheets_metadata] == [
            ("Notes", SheetVisibleEnum.Hidden), ("Orders & 比較", SheetVisibleEnum.Visible),
        ]
        orders = book.get_sheet_by_index(1)
        assert orders.merged_cell_ranges == [((7, 0), (7, 2))]
        return orders.to_python(), book.get_sheet_by_index(0).to_python()


def check_edits(path):
    expected, notes = read_native(path)
    copy = path.with_suffix(".edited.xlsx")
    edited, updated_notes = read_native(copy)
    assert notes == [["Hidden worksheet", 2470.5, "Keep"]]
    assert expected[1][1] == date(2024, 2, 29)
    assert expected[1][6] == 2470.5
    # Calamine reads saved values only. Verify formulas survive even when caches are empty.
    with ZipFile(copy) as archive:
        for index, formulas in enumerate([["'Orders & 比較'!D2*2"], [f"D{i}*2" for i in range(2, 8)]], 1):
            xml = ElementTree.fromstring(archive.read(f"xl/worksheets/sheet{index}.xml"))
            assert [node.text for node in xml.findall(".//{*}f")] == formulas
    assert updated_notes == [["Hidden worksheet", "", "Keep"]]
    for row in expected[1:7]:
        row[6] = ""
    expected[1][1] = date(2028, 2, 29)
    expected[1][3:6] = ["20.75", 25.5, "TRUE"]
    expected[2][4] = "=D2+1"
    expected[3][4] = "_x0041_\r\nCafé & 東京 🧪"
    assert edited == expected, edited


def main():
    with TemporaryDirectory() as folder:
        path = Path(folder) / "orders.xlsx"
        for epoch in (False, True):
            for inline in (False, True):
                expected, display = workbook(path, epoch, inline)
                subprocess.run(["node", Path(__file__).with_name("import.mjs"), path], check=True, timeout=30)
                rows = json.loads(path.with_suffix(".json").read_text())
                lines = [json.loads(line) for line in path.with_suffix(".jsonl").read_text().split("\n") if line]
                for actual in [rows, lines]:
                    assert actual == expected, actual
                    assert all(type(row[5]) is bool for row in actual[1:-2])
                with path.with_suffix(".csv").open(encoding="utf-8-sig", newline="") as source:
                    assert list(csv.reader(source, strict=True)) == display
                check_edits(path)
                print(f"XLSX import and edited copy passed ({1904 if epoch else 1900}, {'inline' if inline else 'shared'} strings)")


if __name__ == "__main__":
    main()
