"""Compare the numeric XML saved after localized Excel paste against exact decimal percentages."""

from decimal import Decimal
from io import BytesIO
import json
from pathlib import Path
import subprocess
from xml.etree import ElementTree
from zipfile import ZipFile


rates = [f"{Decimal(n).scaleb(-1)}%" for n in range(-1000, 1001)]
rates += ["0.0000000000001%", "12.3456789012345%", "1.234E+5%", "1E-305%", "−0.7%", "１２．３％", "١٢٫٣٪"]
expected = [Decimal(rate[:-1].replace("−", "-").replace("．", ".").replace("٫", ".")).scaleb(-2) for rate in rates]
xlsx = subprocess.check_output(
    ["node", Path(__file__).with_suffix(".mjs")], input=json.dumps(rates).encode(), timeout=30,
)
with ZipFile(BytesIO(xlsx)) as archive:
    sheet = ElementTree.fromstring(archive.read("xl/worksheets/sheet1.xml"))
cells = {cell.attrib["r"]: cell for cell in sheet.iterfind(".//{*}c")}
assert len(cells) == 2 * len(rates)
for row, value in enumerate(expected, 1):
    for column in "AB":
        cell = cells[f"{column}{row}"]
        assert cell.get("t", "n") == "n", (column, row, rates[row - 1])
        actual = Decimal(cell.findtext("{*}v"))
        assert actual == value, (column, row, rates[row - 1], actual, value)
print(f"Decimal verified {len(cells)} percentage cells saved to XLSX across two locales.")
