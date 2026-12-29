"""Compare the exported print sheets with independently rendered source pages."""

from PIL import Image, ImageChops


def read_page(label, number, size):
    with Image.open(f"{label}-{number}.png") as image:
        assert image.size == size, (label, number, image.size)
        return image.convert("RGB")


source = {i: read_page("original", i, (378, 576)) for i in range(1, 7)}
assert len({page.getpixel((180, 270)) for page in source.values()}) == 6, "Source pages must be distinct"

# Two folded Letter sheets, front then back. Padding fills positions 7 and 8.
order = [(None, 1), (2, None), (6, 3), (4, 5)]
for binding in ("left", "right"):
    for number, pair in enumerate(order, 1):
        actual = read_page(binding, number, (792, 612))
        expected = Image.new("RGB", actual.size, "white")
        for x, page in zip((18, 396), pair if binding == "left" else pair[::-1], strict=True):
            if page is not None:
                expected.paste(source[page], (x, 18))
        bounds = ImageChops.difference(actual, expected).getbbox()
        assert bounds is None, f"{binding} binding, side {number} differs within {bounds}"
