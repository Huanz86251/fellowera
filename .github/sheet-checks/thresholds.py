"""Compare cropped worksheet icons with decimal cutoffs before and after a native edit."""

from decimal import Decimal
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from openpyxl import Workbook, load_workbook
from openpyxl.formatting.rule import IconSetRule

MARKS = ["arrow-down-red", "arrow-right-amber", "arrow-up-green"]
SALES = [0.2, 0.3, 0.4, 0.5, 0.6]
COLUMNS = [
    ("Sales", SALES, "percent", [0, 50, 100], False, True),
    ("Costs", [0.1, 0.2, 0.3, 0.4, 0.5], "percent", [0, 50, 100], True, True),
    ("Loss", [-0.5, -0.4, -0.3, -0.2, -0.1], "percent", [0, 50, 100], False, False),
    ("Fixed", SALES, "num", [0, 0.4, 0.6], False, True),
    ("Margin", [0.1, 0.15, 0.3, 0.45, 0.5], "percent", [0, 12.5, 87.5], False, True),
    ("Rank", [*range(159, 251), *range(159)], "percentile", [0, 64.4, 100], False, True),
]


def create(path):
    book = Workbook()
    sheet = book.active
    for col, (name, values, kind, cuts, reverse, inclusive) in enumerate(COLUMNS, 1):
        letter = sheet.cell(1, col, name).column_letter
        for row, value in enumerate(values, 2):
            sheet.cell(row, col, value)
        rule = IconSetRule("3Arrows", kind, cuts, showValue=False, reverse=reverse)
        rule.iconSet.cfvo[1].gte = inclusive
        sheet.conditional_formatting.add(f"{letter}2:{letter}{len(values) + 1}", rule)
    book.save(path)


def expected(path, edited):
    sheet = load_workbook(path).active
    columns = []
    for col, (name, values, kind, cuts, reverse, inclusive) in enumerate(COLUMNS, 1):
        letter = sheet.cell(1, col).column_letter
        scores = [cell.value for cell in sheet[letter][1:len(values) + 1]]
        assert scores == ([0.7, *values[1:]] if edited and name == "Sales" else values)
        rule, = sheet.conditional_formatting[f"{letter}2:{letter}{len(values) + 1}"]
        icons = rule.iconSet
        assert icons.iconSet == "3Arrows" and icons.showValue is False and icons.reverse == reverse
        assert [(point.type, point.val) for point in icons.cfvo] == [(kind, cut) for cut in cuts]
        assert icons.cfvo[1].gte == inclusive and icons.cfvo[2].gte is not False
        numbers = [Decimal(str(n)) for n in scores]
        low, high = min(numbers), max(numbers)
        first, last = [Decimal(str(n)) for n in cuts[1:]]
        if kind == "percent":
            first, last = [low + (high - low) * n / 100 for n in (first, last)]
        if kind == "percentile":
            # Both requested ranks are exact integers in this population.
            ranks = [(len(numbers) - 1) * n / 100 for n in (first, last)]
            assert all(i == int(i) for i in ranks)
            first, last = [sorted(numbers)[int(i)] for i in ranks]
        marks = MARKS[::-1] if reverse else MARKS
        # The whole column participates even though both previews are cropped.
        columns.append([marks[2] if n >= last else marks[1] if n > first or (inclusive and n == first)
                        else marks[0] for n in numbers[1:5]])
    return columns


def main():
    with TemporaryDirectory() as folder:
        original = Path(folder) / "sales.xlsx"
        edited = Path(folder) / "edited.xlsx"
        create(original)
        result = subprocess.run(["node", Path(__file__).with_suffix(".mjs"), original, edited],
                                stdout=subprocess.PIPE, check=True, timeout=30)
        for path, views in zip([original, edited], json.loads(result.stdout), strict=True):
            reference = expected(path, path == edited)
            for label, view in zip(["grid", "print"], views, strict=True):
                for column, actual, wanted in zip(COLUMNS, view, reference, strict=True):
                    assert actual == wanted, (path.name, label, column[0], actual, wanted)
    print("Worksheet and print icons matched decimal cutoffs before and after editing an offscreen value.")


if __name__ == "__main__":
    main()
