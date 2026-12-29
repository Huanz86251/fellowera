"""Check both the screen and paper appearance of fixed form copies."""

import argparse
import os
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


def verify_refill(folder):
    checks = Path(__file__).resolve().parent
    jar = folder / "openpdf.jar"
    subprocess.run([
        "bash", checks / "maven-reader.sh", "com/github/librepdf/openpdf/3.0.8/openpdf-3.0.8.jar",
        "1fcd3bbf1d50cfd06eac40ff02391c859dda17abf9199f82c3bef9f90a0961ae", "3000000", jar,
    ], check=True, timeout=100)
    jdk = os.environ.get("JAVA_HOME_21_X64")
    java = Path(jdk) / "bin/java" if jdk else "java"
    subprocess.run([
        java, "-Xmx128m", "-Djava.awt.headless=true", f"-Duser.home={folder}",
        "-cp", jar, checks / "RefillForm.java",
    ], cwd=folder, check=True, timeout=45)
    for mode in ("screen", "paper"):
        render(folder, "refill", mode)
    for number in range(1, 5):
        screen = image(folder, "fixed", "screen", number)
        paper = image(folder, "fixed", "paper", number)
        refill = image(folder, "refill", "paper", number)
        # A print-only field must change on paper on every page, and only inside
        # its original rectangle. The screen must still match the fixed copy.
        assert ImageChops.difference(screen, image(folder, "refill", "screen", number)).getbbox() is None, number
        bounds = ImageChops.difference(screen, paper).getbbox()
        assert bounds and ImageChops.difference(paper, refill).getbbox(), number
        assert ImageChops.difference(screen.crop(bounds), refill.crop(bounds)).getbbox(), number
        paper.paste(refill.crop(bounds), bounds)
        assert ImageChops.difference(paper, refill).getbbox() is None, number
    print("OpenPDF refilled four print-only widgets. Ghostscript confirmed all eight screen and paper views.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--refill", action="store_true", help="Check the retained field with OpenPDF and JDK 21")
    args = parser.parse_args()
    with TemporaryDirectory() as tmp:
        subprocess.run(["node", Path(__file__).with_suffix(".mjs"), tmp], check=True, timeout=30)
        verify(Path(tmp))
        if args.refill:
            verify_refill(Path(tmp))
