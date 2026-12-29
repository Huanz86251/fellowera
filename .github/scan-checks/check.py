"""Read real compressed scan outputs with native barcode and text readers."""

import gzip
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unicodedata

from PIL import Image, ImageDraw, ImageFont
import zxingcpp as zx

WIDTH, HEIGHT = 1650, 2200
MARKS = [
    (zx.QRCode, "FE-RIVER-047", 10, 120, 1230),
    (zx.DataMatrix, "FE-MAP-286", 16, 650, 1230),
    (zx.Aztec, "FE-SITE-375", 16, 1130, 1230),
    (zx.Code128, "FE52834610", 8, 160, 1630),
]
BLOCKS = [
    ("eng", "DejaVu Sans", ["River survey at North Creek", "East Bridge 2784", "River Level 14.7"]),
    ("jpn", "Noto Sans CJK JP", ["北の川で水位を調べました。", "観測地点は公園の橋の近くです。", "水温は昨日とほぼ同じです。"]),
    ("ara", "Noto Sans Arabic", ["تقرير عن مستوى المياه في النهر", "تم تسجيل القراءة قرب الجسر", "كان مستوى المياه أعلى من أمس"]),
]


def build(folder):
    sheet = Image.new("RGB", (WIDTH, HEIGHT), "white")
    draw = ImageDraw.Draw(sheet)
    for i, (lang, family, lines) in enumerate(BLOCKS):
        model = Path("node_modules/@tesseract.js-data") / lang / "4.0.0_best_int" / f"{lang}.traineddata.gz"
        (folder / f"{lang}.traineddata").write_bytes(gzip.decompress(model.read_bytes()))
        font_path = subprocess.check_output(["fc-match", "-f", "%{file}", family], text=True)
        font = ImageFont.truetype(font_path, 50)
        rtl = lang == "ara"
        for row, line in enumerate(lines):
            draw.text((1500 if rtl else 100, 115 + 375 * i + 105 * row), line, font=font, fill="#333333",
                      direction="rtl" if rtl else "ltr", anchor="rs" if rtl else "ls")
    boxes = []
    for fmt, text, scale, x, y in MARKS:
        pixels = zx.write_barcode_to_image(zx.create_barcode(text, fmt), scale=scale)
        height, width = pixels.shape
        mark = Image.frombytes("L", (width, height), memoryview(pixels).tobytes())
        sheet.paste(mark, (x, y))
        assert x + width + 30 < WIDTH and y + height + 30 < HEIGHT
        boxes.append((x - 30, y - 30, x + width + 30, y + height + 30))
    sheet.save(folder / "original.pdf", resolution=200, quality=94)
    return boxes


def crop(image, box):
    return image.crop(tuple(round(v * image.height / HEIGHT) for v in box))


def read_marks(image, boxes):
    found = []
    for box in boxes:
        code = zx.read_barcode(crop(image, box))
        found.append((code.format, code.text) if code and code.valid else None)
    return found


def recognize(folder, block, lang):
    # All labels run horizontally. Do not ask the Japanese model to look
    # for a vertical companion language that is absent from the app.
    language = "jpn+~jpn_vert" if lang == "jpn" else lang
    block.save(folder / "region.png")
    return subprocess.check_output(
        ["tesseract", folder / "region.png", "stdout", "-l", language, "--psm", "7"],
        env={**os.environ, "OMP_THREAD_LIMIT": "1", "TESSDATA_PREFIX": str(folder)},
        text=True, timeout=20,
    )


def normalized(text):
    return "".join(unicodedata.normalize("NFC", text).casefold().split())


def check(folder):
    boxes = build(folder)
    subprocess.run(["node", Path(__file__).with_name("worker.mjs"), folder], check=True, timeout=120)
    for edge in [HEIGHT, 1800, 1300, 600]:
        name = "original" if edge == HEIGHT else str(edge)
        subprocess.run(["pdfimages", "-png", folder / f"{name}.pdf", folder / name], check=True, timeout=20)
        with Image.open(folder / f"{name}-000.png") as image:
            assert image.size == (round(WIDTH * edge / HEIGHT), edge)
            found = read_marks(image, boxes)
            expected = [(fmt, payload) for fmt, payload, *_ in MARKS]
            assert found == expected, (name, found)
            if edge == HEIGHT:
                erased = image.copy()
                erased.paste("white", boxes[0])
                assert read_marks(erased, boxes) == [None, *expected[1:]]
            for i, (lang, _, lines) in enumerate(BLOCKS):
                # Read one known label per script in isolation so Tesseract's
                # page segmentation does not conflate columns and barcodes.
                row = 2 if lang == "eng" else 1
                baseline = 115 + 375 * i + 105 * row
                block = crop(image, (0, baseline - 75, WIDTH, baseline + 30))
                result = recognize(folder, block, lang)
                assert normalized(result) == normalized(lines[row]), (name, lang, result)
            print(f"{name}: ZXing-C++ recovered all four payloads and Tesseract read all three reference labels.")
    assert normalized("River Level 147") != normalized(BLOCKS[0][2][2])


with TemporaryDirectory() as temp:
    check(Path(temp))
