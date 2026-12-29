"""Measure printed, replaced and removed page numbers independently of the PDF writer."""

from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageChops


def render(folder, name, expected):
    subprocess.run([
        "gs", "-q", "-dSAFER", "-dNOPAUSE", "-dBATCH", "-dPrinted=true", "-dPDFSTOPONERROR",
        "-dUseCropBox", "-r144", "-sDEVICE=png16m", f"-sOutputFile={name}-%d.png", f"{name}.pdf",
    ], cwd=folder, check=True, timeout=30)
    assert len(list(folder.glob(f"{name}-*.png"))) == 8, name
    text = subprocess.check_output(["pdftotext", "-layout", f"{name}.pdf", "-"], cwd=folder, timeout=10)
    pages = [word.strip() for word in text.decode().split("\f")]
    assert pages == expected + [""], (name, pages)


def read(folder, name, page):
    with Image.open(folder / f"{name}-{page}.png") as image:
        return image.convert("RGB")


def check_ink(original, marked, footer):
    assert marked.size == original.size
    red, green, blue = marked.split()
    ink, other = (blue, red) if footer else (red, blue)
    assert ImageChops.subtract(other, green).getbbox() is None
    bounds = ImageChops.subtract(ink, green).getbbox()
    assert bounds and ImageChops.difference(original, marked).getbbox() == bounds
    left, top, right, bottom = bounds
    # A 12.7 mm inset is 72 pixels at 144 dpi. Allow for typeface side bearings and descent.
    x, y = (marked.width - right, marked.height - bottom) if footer else (left, top)
    assert 68 <= x <= 82 and 68 <= y <= 84, (bounds, marked.size, footer)
    assert 22 <= right - left <= 40 and 16 <= bottom - top <= 25, bounds


def main():
    with TemporaryDirectory() as tmp:
        folder = Path(tmp)
        subprocess.run(["node", Path(__file__).with_suffix(".mjs"), folder], check=True, timeout=30)
        render(folder, "original", [""] * 8)
        render(folder, "top", [f"H{i}" for i in range(1, 9)])
        render(folder, "bottom", ["H1", "H2", "H3", "H2", "H5", "H3", "H4", "H8"])
        render(folder, "removed", [""] * 8)
        for i in range(1, 9):
            original = read(folder, "original", i)
            assert original.size == ((576, 432) if i % 2 else (432, 576)), (i, original.size)
            x, y = original.width // 2, original.height // 2
            assert ImageChops.invert(original).getbbox() == (x - 12, y - 12, x + 12, y + 12)
            top = read(folder, "top", i)
            check_ink(original, top, False)
            updated = read(folder, "bottom", i)
            if i in (1, 4, 6, 7):
                check_ink(original, updated, True)
            else:
                assert ImageChops.difference(top, updated).getbbox() is None, i
            assert ImageChops.difference(original, read(folder, "removed", i)).getbbox() is None, i
    print("Ghostscript verified 32 printed pages across rotations, crop orders, unit scales and label edits.")


if __name__ == "__main__":
    main()
