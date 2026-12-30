"""Compare the browser worker's TIFF raster decoder with independently encoded Pillow scans."""

from io import BytesIO
import json
from pathlib import Path
import subprocess

from PIL import Image


def source(mode):
    image = Image.new(mode, (37, 19))  # Rows must keep the three padding bits in bilevel scans.
    if mode == "P":
        image.putpalette(bytes(i * 51 % 256 for i in range(768)))
    if mode == "1":
        image.putdata([255 * ((x ^ y) % 3 == 0) for y in range(19) for x in range(37)])
    else:
        image.frombytes(bytes((i * 31 + i // 7) % 256 for i in range(len(image.tobytes()))))
    return image


def encode(image, codec, fill, rows=None, predictor=1):
    output = BytesIO()
    options = {266: fill}
    if rows:
        options[278] = rows
    if predictor != 1:
        options[317] = predictor
    image.save(output, format="TIFF", compression=codec, tiffinfo=options)
    with Image.open(output) as page:
        assert page.size == image.size and page.tag_v2.get(266, 1) == fill
        strips = len(page.tag_v2[273])
        assert (strips > 1) == bool(rows)
        if predictor != 1:
            assert page.tag_v2[317] == predictor
        if image.mode.startswith("I;16"):
            # Preserve the high byte, independent of the file's byte order.
            gray = bytes(page.getpixel((x, y)) >> 8 for y in range(page.height) for x in range(page.width))
            pixels = Image.frombytes("L", page.size, gray).convert("RGBA")
        else:
            pixels = page.convert("RGBA")
        return [f"{image.mode}/{codec}/{strips} strips/fill={fill}", output.getvalue().hex(), pixels.tobytes().hex()]


cases = []
for mode in ("1", "L", "P", "RGB", "RGBA", "CMYK", "I;16", "I;16B"):
    image = source(mode)
    codecs = ["raw", "packbits", "tiff_lzw", "tiff_adobe_deflate"]
    if mode == "1":
        codecs.extend(("tiff_ccitt", "group3", "group4"))
    for codec in codecs:
        for fill in ((1, 2) if mode == "1" else (1,)):
            cases.append(encode(image, codec, fill))
assert len(cases) == 42
# A final strip of just three rows exposes stride and clipping mistakes.
jpeg_pairs = []
for mode in ("L", "RGB", "CMYK"):
    for rows in (None, 8):
        image = source(mode)
        name, first, expected = encode(image, "jpeg", 1, rows)
        cases.append([name, first, expected])
        # Pillow cannot reopen CMYK with FillOrder=2. Verify that the native
        # bands match the first scan in a second reader before reusing its RGBA.
        output = BytesIO()
        image.save(output, format="TIFF", compression="jpeg", tiffinfo={266: 2, 278: rows or image.height})
        second = output.getvalue().hex()
        jpeg_pairs.extend((first, second))
        cases.append([name.replace("fill=1", "fill=2"), second, expected])
subprocess.run(["java", "-Xmx96m", "-Djava.awt.headless=true", Path(__file__).with_name("ReadTiff.java")],
               input="\n".join(jpeg_pairs), text=True, check=True, timeout=30)
for mode in ("L", "RGB", "RGBA", "CMYK", "I;16", "I;16B"):
    for codec in ("tiff_lzw", "tiff_adobe_deflate"):
        cases.append(encode(source(mode), codec, 1, 8, 2))
assert len(cases) == 66
subprocess.run(["node", Path(__file__).with_suffix(".mjs")], input=json.dumps(cases),
               text=True, check=True, timeout=60)
