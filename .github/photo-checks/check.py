"""Check photo PDF pages, embedded drawing images and LaTeX figures against Pillow."""

import json
from pathlib import Path
from random import Random
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image, ImageCms, ImageOps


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
            exif[315] = "Synthetic photographer"
            exif[270] = "Private test caption"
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


def profiled_webp(folder):
    # The same channel values have visibly different meanings in these profiles.
    # Include a plain image without EXIF and a translucent rotated image.
    profiles = Path("/usr/share/color/icc")
    srgb = ImageCms.createProfile("sRGB")
    wide = "compatibleWithAdobeRGB1998"
    expected = {}
    for profile, orientation in ((wide, None), (wide, 2), (wide, 6), ("sRGB", 7)):
        icc = profiles / f"{profile}.icc"
        path = folder / f"icc-{profile}-{orientation or 'plain'}.webp"
        frame = Image.new("RGBA", (176, 112))
        for index, color in enumerate(["#b25d4f", "#60ade2", "#74a360", "#9036b2"]):
            x, y = index % 2 * 88, index // 2 * 56
            frame.paste(color, (x, y, x + 88, y + 56))
        if orientation == 6:
            frame.putalpha(160)
        exif = Image.Exif()
        if orientation:
            exif[274] = orientation
        frame.save(path, lossless=True, icc_profile=icc.read_bytes(), exif=exif.tobytes() if orientation else b"")
        if orientation == 2:
            # A legal EXIF-first layout used to lose wide-gamut colors in Firefox and WebKit.
            data = path.read_bytes()
            start = data.rindex(b"EXIF")
            assert data[30:34] == b"ICCP" and start > 30
            path.write_bytes(data[:30] + data[start:] + data[30:start])
        with Image.open(path) as image:
            image.load()
            assert image.info["icc_profile"] == icc.read_bytes()
            assert image.getexif().get(274) == orientation
            oriented = ImageOps.exif_transpose(image).convert("RGBA")
            managed = ImageCms.profileToProfile(oriented.convert("RGB"), str(icc), srgb)
            managed.putalpha(oriented.getchannel("A"))
            assert matches(signature(oriented), signature(managed)) == (profile == "sRGB")
            expected[path.name] = managed
    return expected


def verify_profiles(folder, profiles, pages):
    failures = []
    for (name, image), page in zip(profiles.items(), pages, strict=True):
        white = Image.new("RGBA", image.size, "white")
        expected = signature(Image.alpha_composite(white, image))
        with Image.open(page) as rendered:
            actual = signature(rendered)
        if not matches(actual, expected, tolerance=8):
            failures.append(f"PDF {name}: expected {expected}, got {actual}")
        size, colors = signature(image, mode="RGBA")
        # The converter resizes to an 88 px long edge. Drawing and LaTeX keep the native dimensions.
        half = tuple(n // 2 for n in size)
        for output, dimensions in [(name + ".png", half), ("drawing-" + name, size), ("figure-" + name, size)]:
            with Image.open(folder / output) as stored:
                assert stored.format == "PNG"
                actual = signature(stored, mode="RGBA")
            if not matches(actual, (dimensions, colors), tolerance=5):
                failures.append(f"{output}: expected {(dimensions, colors)}, got {actual}")
    assert not failures, "\n".join(failures)
    print("Little CMS verified WebP color, orientation and alpha in converted PNGs, drawings, figures and PDFs.")


def gray_scan(folder):
    gray = Image.new("L", (800, 560))
    for index, level in enumerate([16, 88, 164, 240]):
        x, y = index % 2 * 400, index // 2 * 280
        gray.paste(level, (x, y, x + 400, y + 280))
    # A repeatable strip of scanner noise keeps the wrapped image large
    # enough to exercise resampling without disturbing the corner samples.
    gray.paste(Image.frombytes("L", (800, 16), Random(6).randbytes(800 * 16)), (0, 272))
    exif = Image.Exif()
    exif[274] = 6
    path = folder / "scan.jpg"
    gray.save(path, quality=95, progressive=True, exif=exif.tobytes())
    with Image.open(path) as stored:
        assert stored.mode == "L" and stored.info["progressive"] and stored.getexif()[274] == 6
    # Apply the clockwise PDF page rotation once and ignore the camera tag.
    return signature(gray.transpose(Image.Transpose.ROTATE_270).resize((140, 200)))


def signature(image, mode="RGB"):
    rgb = image.convert(mode)
    return rgb.size, tuple(
        rgb.getpixel((rgb.width * x // 4, rgb.height * y // 4))
        for y in (1, 3) for x in (1, 3)
    )


def matches(actual, expected, tolerance=20):
    size, colors = actual
    dimensions, samples = expected
    # Allow JPEG and WebP decoding differences, not a change of quadrant.
    return size == dimensions and all(
        abs(x - y) <= tolerance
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
    assert len(pages) == 9, (name, len(pages))
    return pages


def check_converter(folder, expected):
    # Positive controls prove that the reader can see the original metadata in
    # each container. Check the actual bytes returned by the browser encoder.
    sources = [folder / name for name in expected]
    outputs = [folder / (name + ".png") for name in expected]
    tags = ["Orientation", "Artist", "ImageDescription"]
    report = subprocess.run(
        ["exiftool", "-json", "-n", *("-" + name for name in tags), *sources, *outputs],
        check=True, stdout=subprocess.PIPE, timeout=25,
    )
    records = {Path(row["SourceFile"]): row for row in json.loads(report.stdout)}
    assert len(records) == 2 * len(expected)
    for source, output in zip(sources, outputs, strict=True):
        orientation = int(source.stem.rsplit("-", 1)[1])
        metadata = records[source]
        assert metadata["Orientation"] == orientation
        assert metadata["Artist"] == "Synthetic photographer"
        assert metadata["ImageDescription"] == "Private test caption"
        assert not set(tags).intersection(records[output]), f"Unexpected EXIF in {output.name}"
        (width, height), colors = expected[source.name]
        with Image.open(output) as image:
            assert image.format == "PNG"
            assert matches(signature(image), ((width // 2, height // 2), colors)), source.name
    print(f"ExifTool and Pillow verified orientation, size and metadata removal on {len(outputs)} conversions.")


def print_scans(folder):
    # Uneven page height gives each JPEG-compressed TIFF a short seventh strip.
    for mode, palette in (
        ("L", (8, 75, 164, 243)),
        ("CMYK", ((255, 0, 0, 0), (0, 255, 0, 0), (0, 0, 255, 0), (0, 0, 0, 210))),
        ("RGB", ((240, 21, 40), (0, 235, 30), (0, 14, 245), (200, 50, 205))),
    ):
        scan = Image.new(mode, (384, 197))
        scan.putdata([palette[(x // 96 + y // 64) % 4] for y in range(scan.height) for x in range(scan.width)])
        path = folder / f"{mode}.tif"
        scan.save(path, compression="jpeg", tiffinfo={278: 32}, quality=95)
        with Image.open(path) as image:
            assert len(image.tag_v2[273]) == 7
            yield image.convert("RGB")

    # The same pixels have different meanings on two consecutive pages.
    # Read ICC directly from each TIFF directory. Pillow can retain image.info
    # from an earlier page even when the next one has no profile.
    icc = Path("/usr/share/color/icc/compatibleWithAdobeRGB1998.icc")
    tagged = Image.new("RGB", (384, 197), (178, 93, 79))
    tagged.paste((96, 173, 226), (192, 0, 384, 197))
    plain = tagged.copy()
    tagged.info["icc_profile"] = icc.read_bytes()
    path = folder / "profiled.tif"
    tagged.save(path, save_all=True, append_images=[plain], compression="tiff_adobe_deflate")
    with Image.open(path) as pages:
        assert pages.n_frames == 2 and pages.tag_v2[34675] == icc.read_bytes()
        managed = ImageCms.profileToProfile(pages.convert("RGB"), str(icc), ImageCms.createProfile("sRGB"))
        pages.seek(1)
        assert 34675 not in pages.tag_v2 and pages.tobytes() == plain.tobytes()
        assert not matches(signature(managed), signature(plain), tolerance=8)
    yield managed
    yield plain


def verify_prints(folder, references):
    subprocess.run(["pdfimages", "-png", folder / "prints.pdf", folder / "print"], check=True, timeout=20)
    files = sorted(folder.glob("print-*.png"))
    for file, reference in zip(files, references, strict=True):
        with Image.open(file) as decoded:
            actual = decoded.convert("RGB")
        assert actual.size == reference.size
        for y in (31, 95, 159, 195):
            for x in (48, 144, 240, 336):
                expected = reference.getpixel((x, y))
                observed = actual.getpixel((x, y))
                error = max(abs(a - b) for a, b in zip(expected, observed, strict=True))
                assert error <= 4, f"{file.name} ({x}, {y}) expected {expected}, got {observed}"
    print("Poppler verified 80 patches in five TIFF pages, including per-page RGB profile handling.")


def main():
    with TemporaryDirectory() as directory:
        folder = Path(directory)
        expected = reference(folder)
        profiles = profiled_webp(folder)
        expected_scan = gray_scan(folder)
        prints = list(print_scans(folder))
        # Verify the fixture distinguishes all flips, including mirrors with equal dimensions.
        orientations = list(expected.values())[:8]
        for i, current in enumerate(orientations):
            assert not any(matches(current, other) for other in orientations[:i])
        subprocess.run(
            ["node", Path(__file__).with_name("export.mjs"), folder, *expected, *profiles],
            check=True, timeout=90,
        )
        subprocess.run(
            ["pdftoppm", "-r", "72", folder / "photos.pdf", folder / "page"],
            check=True, timeout=20,
        )
        pages = sorted(folder.glob("page-*.ppm"))
        total = len(expected) + len(profiles)
        assert len(pages) == total, f"Expected {total} pages, got {len(pages)}"
        verify_profiles(folder, profiles, pages[len(expected):])
        for page, (name, sample) in zip(pages[:len(expected)], expected.items(), strict=True):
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
        check_converter(folder, expected)
        verify_prints(folder, prints)
        original = rendered_pages(folder, "original")
        compressed = rendered_pages(folder, "compressed")
        assert len(set(original[:8])) == 4, "Expected four distinct page rotations"
        for tag, (before, after) in enumerate(zip(original[:8], compressed[:8], strict=True), 1):
            assert matches(after, before), f"EXIF {tag} changed page appearance: {before} -> {after}"
        for label, pages in [("original", original), ("compressed", compressed)]:
            assert matches(pages[8], expected_scan), f"Wrong grayscale scan in {label}: {pages[8]}"
    print("Poppler verified eight JPEG orientations across four rotations and a wrapped progressive grayscale scan.")
    print("Pillow verified 24 embedded drawing images and 8 WebP conversions for LaTeX.")
    print(f"Pillow and Poppler verified dimensions and four corners on {total} photo PDF pages.")


if __name__ == "__main__":
    main()
