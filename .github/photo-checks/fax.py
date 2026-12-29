"""Compare PDF scan downloads with synthetic images encoded by libtiff."""

import io
import json
from pathlib import Path
import random
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageOps, features

# Include byte boundaries and fax runs long enough to require multiple makeup codes.
WIDTHS = (1, 2, 3, 7, 8, 9, 13, 31, 63, 64, 65, 127, 256, 511, 1024, 1728, 2496, 2560, 2561, 4097, 5180)
HEIGHT = 17


def strip(image):
    file = io.BytesIO()
    image.save(file, format="TIFF", compression="group4")
    with Image.open(file) as reader:
        assert reader.tag_v2[259] == 4 and reader.tag_v2[262] == 1
        start, = reader.tag_v2[273]
        count, = reader.tag_v2[279]
        assert reader.tobytes() == image.tobytes()
    return file.getvalue()[start:start + count]


def patterns(width, rng):
    yield [i % 2 for i in range(width * HEIGHT)]
    yield [rng.getrandbits(1) for _ in range(width * HEIGHT)]
    yield [(x + y * 3) % width < width // 2 for y in range(HEIGHT) for x in range(width)]
    yield [y % 2 for y in range(HEIGHT) for _ in range(width)]


def check(folder):
    assert features.check("libtiff")
    rng = random.Random(42)
    cases = []
    expected = []
    for width in WIDTHS:
        for values in patterns(width, rng):
            image = Image.new("1", (width, HEIGHT))
            image.putdata([255 * v for v in values])
            cases.append([width, HEIGHT, strip(image).hex()])
            # TIFF uses white samples of one. The direct PDF filter defaults to the opposite polarity.
            expected.extend((image.convert("RGB"), ImageOps.invert(image.convert("RGB"))))

    subprocess.run(["node", Path(__file__).with_suffix(".mjs"), folder],
                   input=json.dumps(cases), text=True, check=True, timeout=60)
    assert len(list(folder.glob("*.png"))) == len(expected) == 168
    # Compare only intact streams with Poppler. The last two pages test strict rejection separately.
    subprocess.run(["pdfimages", "-png", "-l", str(len(expected)), folder / "scans.pdf", folder / "poppler"],
                   check=True, timeout=60)
    for index, reference in enumerate(expected):
        for name in (f"{index}.png", f"poppler-{index:03d}.png"):
            with Image.open(folder / name) as actual:
                assert actual.format == "PNG" and actual.size == reference.size
                assert actual.convert("RGBA").tobytes() == reference.convert("RGBA").tobytes(), (name, actual.size)
    print(f"libtiff, Poppler and Pillow verified {len(expected)} extracted PDF scans across both polarities.")


with TemporaryDirectory() as workspace:
    check(Path(workspace))
