"""Measure the residual tilt of actual PDF page renders with native Leptonica."""

from ctypes import CDLL, POINTER, byref, c_char_p, c_float, c_int, c_void_p
from ctypes.util import find_library
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageDraw, ImageOps

ANGLES = (2, -2)


def reader():
    # The shared library changed names between Leptonica releases.
    name = find_library("leptonica") or find_library("lept")
    if not name:
        raise RuntimeError("Install the Leptonica runtime used by Tesseract.")
    lib = CDLL(name)
    lib.pixRead.argtypes = [c_char_p]
    lib.pixRead.restype = c_void_p
    lib.pixFindSkew.argtypes = [c_void_p, POINTER(c_float), POINTER(c_float)]
    lib.pixFindSkew.restype = c_int
    lib.pixDestroy.argtypes = [POINTER(c_void_p)]
    lib.pixDestroy.restype = None
    return lib


def skew(lib, path):
    pix = c_void_p(lib.pixRead(bytes(path)))
    if not pix:
        raise ValueError(f"Leptonica could not read {path.name}")
    try:
        angle, confidence = c_float(), c_float()
        status = lib.pixFindSkew(pix, byref(angle), byref(confidence))
        assert status == 0 and confidence.value > 1.5, (path.name, status, confidence.value)
        return angle.value
    finally:
        lib.pixDestroy(byref(pix))


def check(folder):
    # A centered, text-like grid avoids any dependence on installed fonts.
    sheet = Image.new("L", (900, 1100), "white")
    draw = ImageDraw.Draw(sheet)
    for y in range(114, 975, 43):
        for x in range(70, 791, 60):
            draw.rectangle((x, y, x + 39, y + 11), fill="black")
    for number, angle in enumerate(ANGLES, 1):
        sheet.rotate(angle, fillcolor="white").save(folder / f"scan-{number}.png")
    subprocess.run(["node", Path(__file__).with_suffix(".mjs"), folder, *map(str, ANGLES)], check=True, timeout=30)
    lib = reader()
    for label, factor in [("original", 1), ("wrong", 2), ("full", 0), ("fit", 0)]:
        subprocess.run(["pdftoppm", "-cropbox", "-mono", "-r", "144", f"{label}.pdf", label],
                       cwd=folder, check=True, timeout=20)
        for number, angle in enumerate(ANGLES, 1):
            path = folder / f"{label}-{number}.pbm"
            measured = skew(lib, path)
            assert abs(measured - factor * angle) < 0.3, (path.name, measured, factor * angle)
            if factor == 0:
                with Image.open(path) as image:
                    assert image.size == sheet.size
                    left, top, right, bottom = ImageOps.invert(image.convert("L")).getbbox()
                assert abs(left + right - sheet.width) <= 6 and abs(top + bottom - sheet.height) <= 6, path.name
                # The unscaled grid spans 760 pixels. Fitting adds white margins.
                width = right - left
                assert (720 <= width <= 740 if label == "fit" else abs(width - 760) <= 4), (path.name, width)
            print(f"{path.name}: {measured:+.3f}° (expected {factor * angle:+d}°)")


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        check(Path(directory))
