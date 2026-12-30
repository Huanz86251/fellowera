"""Exercise the named layer controls in an independent viewer after PDF assembly."""

from itertools import product
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

import cairo
import gi

gi.require_version("Poppler", "0.18")
gi.require_foreign("cairo")
from gi.repository import Poppler


LABELS = ("A Operating", "A Alternate", "Café 東京 Operating", "Café 東京 Alternate")


def patches(page, turned):
    width, height = page.get_size()
    surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, int(width), int(height))
    page.render(cairo.Context(surface))
    # Inspect the alpha channel at the centre of each filled rectangle. The
    # rotated crop has its origin at (17, 28) in the unrotated PDF.
    pixels = surface.get_data().cast("I")
    stride = surface.get_stride() // 4
    points = [(364, 83), (367, 193)] if turned else [(100, 168), (210, 165)]
    return tuple((pixels[y * stride + x] >> 24) == 255 for x, y in points)


def inspect(path):
    doc = Poppler.Document.new_from_file(path.as_uri(), None)
    assert doc.get_n_pages() == 4
    layers = {}
    iterator = Poppler.LayersIter.new(doc)
    while True:
        layer = iterator.get_layer()
        key = layer.get_title()
        assert key not in layers
        layers[key] = layer
        if not iterator.next():
            break
    assert set(layers) == set(LABELS)
    pages = [doc.get_page(i) for i in range(4)]
    for index, page in enumerate(pages):
        assert patches(page, index in (1, 2)) == (True, False), index

    errors = []
    for state in product((False, True), repeat=4):
        for name, enabled in zip(LABELS, state, strict=True):
            if enabled:
                layers[name].show()
            else:
                layers[name].hide()
        for index, page in enumerate(pages):
            expected = state[:2] if index < 2 else state[2:]
            if patches(page, index in (1, 2)) != expected:
                errors.append((state, index))
    return errors


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        subprocess.run(["node", Path(__file__).with_suffix(".mjs"), directory], check=True, timeout=30)
        mismatches = inspect(Path(directory) / "merged.pdf")
        assert not mismatches, mismatches
        control = inspect(Path(directory) / "swapped.pdf")
        assert len(control) == 16 and {index for _, index in control} == {0, 3}, control
        print("Poppler verified 64 page and layer combinations and caught both swapped bindings in 16 page states.")
