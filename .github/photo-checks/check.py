"""Compare a browser-exported photo PDF with Pillow's EXIF transforms using Poppler."""

from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageOps


def reference(folder):
    frame = Image.new("RGB", (176, 112))
    for index, color in enumerate(["#f22327", "#21e531", "#243bed", "#e9f11e"]):
        x, y = index % 2 * 88, index // 2 * 56
        frame.paste(color, (x, y, x + 88, y + 56))
    expected = {}
    for extension in ("jpg", "png", "webp"):
        for orientation in range(1, 9):
            path = folder / f"frame-{extension}-{orientation}.{extension}"
            exif = Image.Exif()
            exif[274] = orientation
            frame.save(path, exif=exif.tobytes())
            with Image.open(path) as image:
                image.load()
                assert image.getexif().get(274) == orientation, f"Missing EXIF tag in {path.name}"
                expected[path.name] = signature(ImageOps.exif_transpose(image))
    return expected


def signature(image):
    rgb = image.convert("RGB")
    return rgb.size, tuple(
        rgb.getpixel((rgb.width * x // 4, rgb.height * y // 4))
        for y in (1, 3) for x in (1, 3)
    )


def matches(actual, expected):
    size, colors = actual
    dimensions, samples = expected
    # Allow JPEG and WebP decoding differences, not a change of quadrant.
    return size == dimensions and all(
        abs(x - y) <= 20
        for a, b in zip(colors, samples, strict=True)
        for x, y in zip(a, b, strict=True)
    )


def main():
    with TemporaryDirectory() as directory:
        folder = Path(directory)
        expected = reference(folder)
        # Verify the fixture distinguishes all flips, including mirrors with equal dimensions.
        orientations = list(expected.values())[:8]
        for i, current in enumerate(orientations):
            assert not any(matches(current, other) for other in orientations[:i])
        subprocess.run(
            ["node", Path(__file__).with_name("export.mjs"), folder, *expected],
            check=True, timeout=90,
        )
        subprocess.run(
            ["pdftoppm", "-r", "72", folder / "photos.pdf", folder / "page"],
            check=True, timeout=20,
        )
        pages = sorted(folder.glob("page-*.ppm"))
        assert len(pages) == len(expected), f"Expected {len(expected)} pages, got {len(pages)}"
        for page, (name, sample) in zip(pages, expected.items(), strict=True):
            with Image.open(page) as rendered:
                actual = signature(rendered)
            assert matches(actual, sample), f"{name}: expected {sample}, got {actual}"
    print(f"Pillow and Poppler verified dimensions and four corners on {len(expected)} photo PDF pages.")


if __name__ == "__main__":
    main()
