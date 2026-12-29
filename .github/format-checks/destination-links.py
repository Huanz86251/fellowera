"""Check named PDF link and bookmark targets with Poppler before and after page selection."""

from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from xml.etree import ElementTree


def check_pages(path, titles, expected):
    xml = subprocess.check_output(
        ["pdftohtml", "-q", "-i", "-xml", "-stdout", path], cwd=path.parent, timeout=15,
    )
    document = ElementTree.fromstring(xml)
    pages = document.findall("page")
    assert [page.findtext("text") for page in pages] == titles, path.name
    contents = pages[titles.index("Contents")]
    assert ["".join(node.itertext()) for node in contents.findall("text")[1:]] == [
        "Dispatch", "Parts", "Alias", "Obsolete",
    ], path.name
    links = {link.text: int(link.attrib["href"].rsplit("#", 1)[1])
             for link in contents.findall("text/a") if link.get("href")}
    bookmarks = {item.text: int(item.attrib["page"]) for item in document.findall("outline/item")}
    assert links == expected, (path.name, "links", links)
    assert bookmarks == expected, (path.name, "bookmarks", bookmarks)


def check(folder):
    subprocess.run(["node", Path(__file__).with_suffix(".mjs"), folder], check=True, timeout=30)
    source = folder / "source.pdf"
    listing = subprocess.check_output(["pdfinfo", "-dests", source], cwd=folder, text=True, timeout=15)
    names = re.findall(r'^\s*(\d+)\s+\[\s*Fit\s*\]\s+"([^"]+)"', listing, re.MULTILINE)
    assert {name: int(page) for page, name in names} == {
        "old": 2, "alias": 3, "dispatch": 3, "part A": 4,
    }, listing
    check_pages(source, ["Contents", "Old policy", "Dispatch checklist", "Parts list"],
                {"Dispatch": 3, "Parts": 4, "Alias": 3, "Obsolete": 2})
    check_pages(folder / "selected.pdf", ["Parts list", "Dispatch checklist", "Contents"],
                {"Dispatch": 2, "Parts": 1, "Alias": 2})
    print("Poppler followed three links and bookmarks after PDF reordering and confirmed the dropped target.")


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        folder = Path(directory) / "readers" / "files"
        folder.mkdir(parents=True)
        check(folder)
