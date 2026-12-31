"""Verify both source URLs and the actual combined PDF with pdfnaut, without opening any link."""

from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import urljoin

from pdfnaut import PdfDocument


def links(page):
    rows = []
    for annotation in page["Annots"]:
        assert str(annotation["Subtype"]) == "/Link"
        action = annotation["A"]
        assert str(action["S"]) == "/URI"
        rows.append((bytes(annotation["NM"]), bytes(annotation["Contents"]),
                     tuple(annotation["Rect"]), bytes(action["URI"]).decode("ascii")))
    return rows


def bookmarks(parent):
    bookmark = parent["First"]
    targets = []
    for _ in range(4):
        action = bookmark["A"]
        assert str(action["S"]) == "/URI"
        targets.append(bytes(action["URI"]).decode("ascii"))
        bookmark = bookmark.get("Next")
    assert bookmark is None
    return targets


def check(folder, field):
    subprocess.run(["node", Path(__file__).with_suffix(".mjs"), folder, field], check=True, timeout=30)
    combined = PdfDocument(folder / "combined.pdf", strict=True)
    assert len(combined.pages) == 2
    group = combined.trailer["Root"]["Outlines"]["First"]
    for index, host in enumerate(("north", "south")):
        original = PdfDocument(folder / f"{host}.pdf", strict=True)
        base = bytes(original.trailer["Root"]["URI"]["Base"]).decode("ascii")
        assert base == f"https://{host}.example.invalid/project/notes/"
        source = links(original.pages[0])
        assert source == [
            (f"{host}-300".encode(), b"Route map", (28, 296, 162, 316), "../maps/east%20wing.pdf#page=3"),
            (f"{host}-240".encode(), b"Site index", (28, 236, 162, 256), "https://reference.example.invalid/index"),
        ]
        expected = [(key, text, bounds, urljoin(base, uri)) for key, text, bounds, uri in source]
        actual = links(combined.pages[index])
        assert actual == expected, (field, host, actual, expected)
        targets = bookmarks(original.trailer["Root"]["Outlines"])
        assert bookmarks(group) == [urljoin(base, uri) for uri in targets], (field, host)
        group = group.get("Next")
    assert group is None


if __name__ == "__main__":
    for field in ("Base", "URI", "labels"):
        with TemporaryDirectory() as directory:
            check(Path(directory), field)
    print("pdfnaut confirmed 12 links and 24 web bookmarks across documents with distinct URL bases.")
