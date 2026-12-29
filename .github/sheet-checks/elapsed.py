"""Compare XLSX durations and clock displays with C++20 chrono and Python datetime."""

import csv
from datetime import datetime, timedelta
from io import BytesIO, StringIO
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from xml.etree import ElementTree
from zipfile import ZipFile

from openpyxl import Workbook
from openpyxl.utils.datetime import CALENDAR_MAC_1904, CALENDAR_WINDOWS_1900


# Integer microseconds on both sides of rounding boundaries, excluding exact ties.
SAMPLES = [
    ("h", 0, 59_499_800), ("h", 0, 59_500_200), ("h", 1, 3_599_960_000),
    ("h", 2, 97_259_996_000), ("h", 3, 100_799_999_800),
    ("m", 0, 3_599_800_000), ("m", 3, 59_999_300), ("m", 3, 59_999_800),
    ("s", 3, 42_499_800), ("s", 3, 42_500_200), ("s", 3, 42_875_000),
    ("s", 2, 97_259_931_200), ("s", 1, 42_999_800),
    ("s", 3, 200), ("h", 3, 499), ("h", 3, 501),
]
FORMATS = {"h": "[h]:mm:ss", "m": "[m]:ss", "s": "[s]"}


def read_displays(book):
    stream = BytesIO()
    book.save(stream)
    rows = book.active.max_row - 1
    result = json.loads(subprocess.check_output(
        ["node", Path(__file__).with_suffix(".mjs"), str(rows)], input=stream.getvalue(), timeout=30,
    ))
    assert result["grid"] == list(csv.reader(StringIO(result["csv"]))), "CSV differs from the grid"
    return stream, result


def check_calendar(epoch):
    book = Workbook()
    book.epoch = epoch
    sheet = book.active
    sheet.append(["Timestamp"])
    expected = []
    # Just before and after a carry at each displayed precision. Use datetime
    # arithmetic for date changes and keep the input clear of exact ties.
    for day in (datetime(2024, 2, 29), datetime(2025, 12, 31)):
        for seconds in (60, 3600, 43200, 86400):
            boundary = day + timedelta(seconds=seconds)
            for places in range(4):
                tick = timedelta(microseconds=10 ** (6 - places))
                for offset in (0.75, 0.25):
                    sheet.append([boundary - tick * offset])
                    sheet.cell(sheet.max_row, 1).number_format = "yyyy-mm-dd hh:mm:ss" + (
                        "." + "0" * places if places else ""
                    )
                    shown = boundary - tick if offset > 0.5 else boundary
                    expected.append([shown.isoformat(" ", "microseconds")[:20 + places if places else 19]])
    _, result = read_displays(book)
    for index, (wanted, row) in enumerate(zip(expected, result["grid"], strict=True), 2):
        assert row == wanted, (epoch, sheet.cell(index, 1).value, wanted, row)


def check(clock, epoch):
    samples = SAMPLES.copy()
    if epoch == CALENDAR_MAC_1904:
        samples.extend((unit, places, -micros) for unit, places, micros in SAMPLES)
    data = "".join(f"{unit} {places} {micros}\n" for unit, places, micros in samples)
    expected = subprocess.check_output([clock], input=data, text=True, timeout=5).splitlines()
    book = Workbook()
    book.epoch = epoch
    sheet = book.active
    sheet.append(["Elapsed"])
    for row, (unit, places, micros) in enumerate(samples, 2):
        cell = sheet.cell(row, 1, micros / 86_400_000_000)
        cell.number_format = FORMATS[unit] + ("." + "0" * places if places else "")
    stream, result = read_displays(book)
    with ZipFile(stream) as archive:
        xml = ElementTree.fromstring(archive.read("xl/worksheets/sheet1.xml"))
    raw = [float(node.text) for node in xml.findall(".//{*}c[@t='n']/{*}v")]
    assert [json.loads(line) for line in result["jsonl"].splitlines()] == [[value] for value in raw]
    for sample, label, row, serial in zip(samples, expected, result["grid"], raw, strict=True):
        assert abs(serial * 86_400_000_000 - sample[2]) < 0.1, sample
        assert row == [label], (epoch, sample, label, row)


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        executable = Path(directory) / "clock"
        subprocess.run([
            "g++", "-std=c++20", "-Wall", "-Wextra", Path(__file__).with_suffix(".cpp"), "-o", executable,
        ], check=True, timeout=30)
        check(executable, CALENDAR_WINDOWS_1900)
        check(executable, CALENDAR_MAC_1904)
    print("C++20 chrono verified elapsed times in both Excel calendars, signed 1904 durations and raw JSONL serials.")
    for calendar in (CALENDAR_WINDOWS_1900, CALENDAR_MAC_1904):
        check_calendar(calendar)
    print("Python datetime verified 128 clock displays across leap day and year-end with preview and CSV.")
