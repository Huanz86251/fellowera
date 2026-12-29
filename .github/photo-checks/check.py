"""Check photo PDF pages, embedded drawing images and LaTeX figures against Pillow."""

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
    for orientation in range(1, 9):
        exif = Image.Exif()
        exif[274] = orientation
        frame.resize((800, 560)).save(folder / f"embedded-{orientation}.jpg", quality=95, exif=exif.tobytes())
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


def rendered_pages(folder, name):
    subprocess.run(
        ["pdftoppm", "-r", "18", folder / f"{name}.pdf", folder / name],
        check=True, timeout=20,
    )
    pages = []
    for path in sorted(folder.glob(f"{name}-*.ppm")):
        with Image.open(path) as image:
            pages.append(signature(image))
    assert len(pages) == 8, (name, len(pages))
    return pages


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
        failures = []
        for name, sample in expected.items():
            for kind in ("drawing", "figure"):
                if kind == "figure" and not name.endswith(".webp"):
                    continue
                with Image.open(folder / f"{kind}-{name}") as stored:
                    actual = signature(stored)
                if not matches(actual, sample):
                    failures.append(f"{kind} {name}")
        assert not failures, f"Wrong orientation in {failures}"
        original = rendered_pages(folder, "original")
        compressed = rendered_pages(folder, "compressed")
        assert len(set(original)) == 4, "Expected four distinct page rotations"
        for tag, (before, after) in enumerate(zip(original, compressed, strict=True), 1):
            assert matches(after, before), f"EXIF {tag} changed page appearance: {before} -> {after}"
    print("Poppler verified eight embedded JPEG orientations across four page rotations after compression.")
    print("Pillow verified 24 embedded drawing images and 8 WebP conversions for LaTeX.")
    print(f"Pillow and Poppler verified dimensions and four corners on {len(expected)} photo PDF pages.")


if __name__ == "__main__":
    main()
