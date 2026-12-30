"""Compare XLSX and BIFF8 format sections with LibreOffice's displayed CSV output."""
import csv
from datetime import datetime
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from openpyxl import Workbook
from openpyxl.utils.datetime import CALENDAR_MAC_1904, CALENDAR_WINDOWS_1900


def fixture(path, epoch):
    book = Workbook()
    book.epoch = epoch
    sheet = book.active
    sheet.column_dimensions["B"].width = 42
    sheet.append(["Case", "Value"])
    day = datetime(2024, 2, 29)
    mixed = "[>=40000]yyyy-mm-dd;[<1]hh:mm:ss;0.00"
    elapsed = '[h]:mm:ss;[Red]-[h]:mm:ss;"Off"'
    samples = [
        ("Date", day, mixed),
        ("Clock", 0.75, mixed),
        ("Quantity", 2.75, mixed),
        ("Zero", 0, "yyyy-mm-dd;[Red]0.00;0.00"),
        ("Semicolon", day, 'yyyy-mm-dd" ; "hh:mm:ss'),
        ("Duration", 1 + 59.8 / 86400, elapsed),
        ("Carry", 2 - 0.4 / 86400, "[h]:mm:ss;@"),
        ("Stopped", 0, elapsed),
        ("Hidden", "ABC", "0;[Red]-0;0;"),
        ("Literal", "ABC", '0;[Red]-0;0;"Archived"'),
        ("Prefix", "ABC", '0;[Red]-0;0;"ID; "@'),
        ("Short", "ABC", '0;"Code "@'),
    ]
    if epoch == CALENDAR_MAC_1904:
        samples.append(("Negative", -0.5, '[h]:mm:ss;"Early "[h]:mm:ss;"Off"'))
    for case, value, code in samples:
        sheet.append([case, value])
        sheet.cell(sheet.max_row, 2).number_format = code
    book.save(path)
    return [value == day for _, value, _ in samples]


with TemporaryDirectory() as work:
    folder = Path(work)
    files = {folder / "windows.xlsx": CALENDAR_WINDOWS_1900, folder / "mac.xlsx": CALENDAR_MAC_1904}
    dates = {path: fixture(path, epoch) for path, epoch in files.items()}
    # CSV fields use UTF-8, US English and the displayed cell contents.
    subprocess.run([
        "soffice", "-env:UserInstallation=" + (folder / "profile").as_uri(), "--headless", "--norestore",
        "--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76,1,,1033,false,true,true", "--outdir", folder, *files,
    ], env={**os.environ, "LC_ALL": "C.UTF-8"}, check=True, timeout=120)
    for path, calendar in dates.items():
        with path.with_suffix(".csv").open(encoding="utf-8", newline="") as stream:
            expected = list(csv.reader(stream))[1:]
        assert len(expected) == len(calendar)
        subprocess.run([
            "node", Path(__file__).with_suffix(".mjs"), path,
        ], input=json.dumps([expected, calendar]), text=True, check=True, timeout=30)
    print("Verified cell labels and chart dates against Calc in both Excel epochs and formats.")
