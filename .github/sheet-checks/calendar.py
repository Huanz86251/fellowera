"""Compare worksheet date labels and their printed PDF axes across Excel epochs."""

from base64 import b64decode
from datetime import date, datetime
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess

from openpyxl import Workbook
from openpyxl.utils.datetime import CALENDAR_MAC_1904, CALENDAR_WINDOWS_1900


SAMPLES = {
    "Origin": ["1904-01-01", "1904-01-02", "1904-01-03"],
    "Clock": ["2024-02-29 08:30", "2024-02-29 08:33", "2024-02-29 08:36"],
    "Leap": ["2024-02-24", "2024-02-29", "2024-03-05"],
}


def export(epoch):
    book = Workbook()
    book.epoch = epoch
    book.remove(book.active)
    for name, samples in SAMPLES.items():
        sheet = book.create_sheet(name)
        sheet.append(["Time", "Signal"])
        for row, sample in enumerate(samples, 2):
            clock = " " in sample
            moment = datetime.fromisoformat(sample) if clock else date.fromisoformat(sample)
            sheet.append([moment, 10 + row])
            sheet.cell(row, 1).number_format = "yyyy-mm-dd hh:mm" if clock else "yyyy-mm-dd"
    data = BytesIO()
    book.save(data)
    charts = json.loads(subprocess.check_output(
        ["node", Path(__file__).with_suffix(".mjs")], input=data.getvalue(), timeout=30,
    ))
    assert charts.keys() == SAMPLES.keys(), charts.keys()
    first = 0 if epoch == CALENDAR_MAC_1904 else 1462
    assert charts["Origin"]["serials"] == [first, first + 1, first + 2]
    printed = {}
    for name, chart in charts.items():
        assert chart["display"] == chart["review"] == SAMPLES[name], (name, chart["display"], chart["review"])
        text = subprocess.check_output(
            ["pdftotext", "-layout", "-enc", "UTF-8", "-", "-"],
            input=b64decode(chart["pdf"], validate=True), timeout=10,
        )
        printed[name] = " ".join(text.decode().split())
        assert "Time (UTC)" in printed[name], printed[name]
    return printed


def main():
    printed = export(CALENDAR_WINDOWS_1900)
    mac = export(CALENDAR_MAC_1904)
    for name, text in printed.items():
        assert text == mac[name], (name, text, mac[name])
    assert all(day in printed["Origin"] for day in SAMPLES["Origin"]), printed["Origin"]
    assert "Time (UTC) · 2024-02-29" in printed["Clock"], printed["Clock"]
    assert "08:30" in printed["Clock"] and "08:36" in printed["Clock"], printed["Clock"]
    ticks = re.findall(r"\d{4}-\d{2}-\d{2}", printed["Leap"])
    assert "2024-02-29" in ticks and ticks[0] < "2024-02-29" < ticks[-1], ticks
    print("OpenPyXL and Poppler verified six date charts across both Excel epochs, serial zero and leap day.")


if __name__ == "__main__":
    main()
