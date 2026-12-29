"""Check both the screen and paper appearance of fixed form copies."""

from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageChops


def render(folder, name, mode):
    subprocess.run([
        "gs", "-q", "-dSAFER", "-dNOPAUSE", "-dBATCH", "-dPDFSTOPONERROR",
        "-dPrinted=" + ("true" if mode == "paper" else "false"), "-r144", "-sDEVICE=png16m",
        f"-sOutputFile={name}-{mode}-%d.png", f"{name}.pdf",
    ], cwd=folder, check=True, timeout=30)
    assert len(list(folder.glob(f"{name}-{mode}-*.png"))) == 4


def image(folder, name, mode, number):
    with Image.open(folder / f"{name}-{mode}-{number}.png") as source:
        return source.convert("RGB")


def verify(folder):
    for name in ("original", "fixed"):
        for mode in ("screen", "paper"):
            render(folder, name, mode)
    for number in range(1, 5):
        screen = image(folder, "original", "screen", number)
        paper = image(folder, "original", "paper", number)
        # Prove the renderer actually respects NoView and Print on every rotation.
        assert ImageChops.invert(screen).getbbox(), number
        extra = ImageChops.difference(screen, paper).getbbox()
        assert extra, number
        assert ImageChops.invert(screen.crop(extra)).getbbox() is None, number
        for mode, original in (("screen", screen), ("paper", paper)):
            fixed = image(folder, "fixed", mode, number)
            assert fixed.size == original.size
            assert ImageChops.difference(original, fixed).getbbox() is None, (number, mode)
    print("Ghostscript verified 16 paper and screen views before and after fixing form fields.")


if __name__ == "__main__":
    with TemporaryDirectory() as tmp:
        subprocess.run(["node", Path(__file__).with_suffix(".mjs"), tmp], check=True, timeout=30)
        verify(Path(tmp))
