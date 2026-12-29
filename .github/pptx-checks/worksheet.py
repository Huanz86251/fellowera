"""Check embedded worksheet images and editable cells in a real two-slide download."""

from io import BytesIO
from pathlib import Path
import posixpath
import subprocess
import sys
from tempfile import TemporaryDirectory
from xml.etree.ElementTree import fromstring
from zipfile import ZipFile

from openpyxl import Workbook
from openpyxl.formatting.rule import ColorScaleRule, DataBarRule, IconSetRule
from PIL import Image

HEADINGS = ["Item", "Sales", "Bar", "Scaled bar", "Shade", "Scaled shade"]


def workbook(folder):
    book = Workbook()
    sheet = book.active
    sheet.append(HEADINGS)
    for i, n in enumerate([-1, -0.5, 0, 0.5, 1]):
        sheet.append([f"Item {i}", (i + 2) / 10, n, n * 9.2e307, n, n * 9.2e307])
    for column in ("D", "F"):
        for cell in sheet[column][1:]:
            cell.number_format = "0.0E+00"
    add = sheet.conditional_formatting.add
    add("B2:B6", IconSetRule("3Arrows", "percent", [0, 50, 100], showValue=True))
    for col in "CD":
        add(f"{col}2:{col}6", DataBarRule(start_type="min", end_type="max", color="FF0044CC",
                                          minLength=0, maxLength=100, showValue=False))
    for col in "EF":
        add(f"{col}2:{col}6", ColorScaleRule(start_type="min", start_color="FF000000",
                                              end_type="max", end_color="FFFFFFFF"))
    book.save(folder / "scores.xlsx")


def read_rows(folder, styled):
    with ZipFile(folder / ("styled.pptx" if styled else "plain.pptx")) as deck:
        assert "ppt/slides/slide3.xml" not in deck.namelist()
        for slide, count in [(1, 3), (2, 2)]:
            relations = fromstring(deck.read(f"ppt/slides/_rels/slide{slide}.xml.rels"))
            targets = {r.get("Id"): r.get("Target") for r in relations}
            table = fromstring(deck.read(f"ppt/slides/slide{slide}.xml")).find(".//{*}tbl")
            header, *rows = table.findall("{*}tr")
            assert [t.text for t in header.findall(".//{*}t")] == HEADINGS
            assert len(rows) == count
            for row in rows:
                cells = row.findall("{*}tc")
                assert len(cells) == len(HEADINGS)
                images = {}
                for i, cell in enumerate(cells):
                    for image in cell.findall("./{*}tcPr/{*}blipFill/{*}blip"):
                        rel, = [v for k, v in image.attrib.items() if k.endswith("}embed")]
                        path = posixpath.normpath("ppt/slides/" + targets[rel])
                        assert path.startswith("ppt/media/") and i not in images
                        with Image.open(BytesIO(deck.read(path))) as source:
                            images[i] = source.convert("RGB")
                yield cells, images


def values(cells):
    return ["".join(t.text or "" for t in cell.findall(".//{*}t")) for cell in cells]


def bar_width(image):
    # Read the center of the gradient, away from the grid and text.
    pixels = [image.getpixel((x, image.height // 2)) for x in range(image.width)]
    return sum(blue - red > 10 for red, _, blue in pixels)


def verify(folder):
    lengths = {2: [], 3: []}
    arrows = [(199, 77, 62)] * 2 + [(197, 138, 36)] * 2 + [(39, 129, 95)]
    plain = read_rows(folder, False)
    for i, ((cells, images), (unstyled, empty)) in enumerate(zip(read_rows(folder, True), plain, strict=True)):
        text = values(cells)
        assert not empty and text == values(unstyled), i
        assert text[:2] == [f"Item {i}", str((i + 2) / 10)], text
        n = (i - 2) / 2
        assert text[2:] == [f"{n:g}", f"{n * 9.2e307:.1E}"] * 2, text
        hidden = ".//{*}rPr/{*}solidFill/{*}srgbClr/{*}alpha[@val='0']"
        assert [j for j, cell in enumerate(cells) if cell.find(hidden) is not None] == [2, 3], i
        assert all(cell.find(hidden) is None for cell in unstyled), i
        assert set(images) == ({1, 2, 3} if i else {1}), (i, images.keys())
        assert sum(n for n, color in images[1].getcolors(images[1].width * images[1].height) if color == arrows[i]) > 50, (i, arrows[i])
        for col in lengths:
            lengths[col].append(bar_width(images[col]) if i else 0)
            shade = cells[col + 2].find("./{*}tcPr/{*}solidFill/{*}srgbClr").get("val")
            assert shade == f"{255 * i // 4:02X}" * 3, (i, col, shade)
    # The column widths may differ, but both scales must show the same fractions.
    for bars in lengths.values():
        assert bars[-1] > 0
        assert all(abs(length / bars[-1] - i / 4) < 0.01 for i, length in enumerate(bars)), bars


if __name__ == "__main__":
    with TemporaryDirectory() as tmp:
        folder = Path(tmp)
        workbook(folder)
        subprocess.run(["node", Path(__file__).with_suffix(".mjs"), folder, sys.argv[1]], check=True, timeout=180)
        verify(folder)
    print("Verified editable values, repeated headings, icon colors, proportional bars and fills on two slides.")
