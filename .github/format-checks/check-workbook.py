"""Read the XLSX independently from the application and verify cell semantics."""

from datetime import datetime

from openpyxl import load_workbook

workbook = load_workbook("sample.xlsx")
assert len(workbook.worksheets) == 1
sheet = workbook.active
assert list(sheet.values) == [
    ("Code", "Amount", "Date", "Notes"),
    ("00017", 19.25, datetime(2024, 2, 29), 'Row 1 & Café, "quoted"\n東京'),
    ("00023", -7, datetime(2025, 3, 1), "=A2+B2"),
    ("00028", 0, datetime(2023, 9, 30), "Test"),
]
assert sheet["D3"].data_type == "s", "An explicitly literal text cell became a formula"
