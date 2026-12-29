"""Verify the visibility, alignment and rendered pixels of synthetic OCR layers with Poppler."""

from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from xml.etree import ElementTree


# Left, top and right edges in displayed page coordinates, in points.
# The pages use translation, unequal scales, a quarter turn and a nested text layer.
TARGETS = [
    [(38, 182, 98), (127, 232, 169)],
    [(73, 229.6, 163), (206.5, 269.6, 269.5)],
    [(55, 165, 130), (166.25, 227.5, 218.75)],
    [(76.8, 159.2, 160.8), (201.4, 239.2, 260.2)],
]
WORDS = ["Visible", "Harbor", "0017"]


def labels(path, include_hidden):
    options = ["-hidden"] if include_hidden else []
    data = subprocess.check_output(
        ["pdftohtml", "-i", "-xml", "-stdout", "-zoom", "1", *options, path], cwd=path.parent, timeout=15,
    )
    pages = ElementTree.fromstring(data).findall("page")
    return [["".join(node.itertext()) for node in page.findall("text")] for page in pages]


def check_positions(path, offset):
    data = subprocess.check_output(["pdftotext", "-bbox", path, "-"], cwd=path.parent, timeout=15)
    pages = ElementTree.fromstring(data).findall(".//{*}page")
    for number, (page, targets) in enumerate(zip(pages, TARGETS, strict=True), 1):
        words = page.findall(".//{*}word")
        assert [word.text for word in words] == WORDS, (path.name, number)
        for word, (left, top, right) in zip(words[1:], targets, strict=True):
            expected = {"xMin": left + offset, "yMin": top, "xMax": right + offset}
            for key, value in expected.items():
                actual = float(word.attrib[key])
                assert abs(actual - value) < 0.05, (path.name, number, word.text, key, actual, value)


def render(path):
    data = subprocess.check_output(["pdftoppm", "-r", "72", path], cwd=path.parent, timeout=15)
    header = b"P6\n400 400\n255\n"
    size = len(header) + 400 * 400 * 3
    assert len(data) == len(TARGETS) * size, path.name
    pages = [data[start:start + size] for start in range(0, len(data), size)]
    assert all(page.startswith(header) for page in pages), path.name
    return pages


def check(folder):
    subprocess.run(["node", Path(__file__).with_suffix(".mjs"), folder], check=True, timeout=30)
    reference = render(folder / "source.pdf")
    for name in ("source", "hidden", "shifted", "visible"):
        path = folder / (name + ".pdf")
        shown = WORDS if name == "visible" else ["Visible"]
        searchable = ["Visible"] if name == "source" else WORDS
        visible = labels(path, False)
        all_text = labels(path, True)
        assert visible == [shown] * len(TARGETS), (name, "visible text", visible)
        assert all_text == [searchable] * len(TARGETS), (name, "searchable text", all_text)
        if name == "source":
            continue
        check_positions(path, 16 if name == "shifted" else 0)
        for number, (original, output) in enumerate(zip(reference, render(path), strict=True), 1):
            assert (original != output) == (name == "visible"), (name, number)
    print("Poppler verified eight hidden words on four unchanged pages and detected shifted and visible text.")


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        # Portable Poppler builds can cache fonts two directories above their working directory.
        files = Path(directory) / "readers" / "files"
        files.mkdir(parents=True)
        check(files)
