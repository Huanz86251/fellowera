"""Check PDF page labels and bookmark targets against pypdf on synthetic pages."""

from base64 import b64decode
from io import BytesIO
import json
from pathlib import Path
import subprocess

from pypdf import PdfReader, PdfWriter
from pypdf.constants import PageLabelStyle as Style
from pypdf.generic import Fit


def fixture():
    writer = PdfWriter()
    for i in range(13):
        # Distinct dimensions identify each physical page independently of its label.
        writer.add_blank_page(width=300 + i, height=500 + 2 * i)
    writer.set_page_label(0, 1, Style.LOWERCASE_ROMAN, prefix="Préface · ", start=4)
    writer.set_page_label(2, 5, Style.UPPERCASE_LETTER, prefix="東京-", start=25)
    writer.set_page_label(6, 9, Style.DECIMAL, prefix="章-", start=9)
    writer.set_page_label(10, 11, Style.UPPERCASE_ROMAN, prefix="قسم ", start=38)
    writer.set_page_label(12, 12, prefix="End")
    parent = writer.add_outline_item(title="Préface", page_number=0)
    writer.add_outline_item(
        title="東京", page_number=3, parent=parent, fit=Fit.xyz(left=35, top=412, zoom=1.25),
    )
    writer.add_outline_item(title="Omitted child", page_number=2, parent=parent)
    writer.add_outline_item(title="Omitted chapter", page_number=9)
    writer.add_outline_item(title="قسم", page_number=11, fit=Fit.fit_horizontally(top=370))
    source = BytesIO()
    writer.write(source)
    return source.getvalue()


def bookmarks(reader):
    def visit(items):
        return [
            visit(item) if isinstance(item, list)
            else (item.title, reader.get_destination_page_number(item), item.dest_array[1:])
            for item in items
        ]
    return visit(reader.outline)


def sizes(reader):
    return [(page.mediabox.width, page.mediabox.height) for page in reader.pages]


def main():
    source = fixture()
    original = PdfReader(BytesIO(source))
    labels = original.page_labels
    assert labels == [
        "Préface · iv", "Préface · v", "東京-Y", "東京-Z", "東京-AA", "東京-BB",
        "章-9", "章-10", "章-11", "章-12", "قسم XXXVIII", "قسم XXXIX", "End",
    ], labels
    # pypdf counts from zero, the app accepts physical page numbers starting at one.
    selection = [11, 4, 0, 6, 3, 7, 5, 8, 12]
    result = json.loads(subprocess.check_output(
        ["node", Path(__file__).with_name("roundtrip.mjs"), *(str(i + 1) for i in selection)],
        input=source, timeout=30,
    ))
    assert result["preview"] == labels, result["preview"]
    labels[7:9] = ["Bölüm zz", "Bölüm aaa"]
    edited = PdfReader(BytesIO(b64decode(result["edited"])))
    assert edited.page_labels == labels, edited.page_labels
    assert sizes(edited) == sizes(original)
    assert bookmarks(edited) == bookmarks(original), bookmarks(edited)

    expected = [
        ("Préface", selection.index(0), ["/Fit"]),
        [("東京", selection.index(3), ["/XYZ", 35, 412, 1.25])],
        ("قسم", selection.index(11), ["/FitH", 370]),
    ]
    physical = sizes(original)
    for key, outline in (("selected", expected), ("plain", [])):
        extracted = PdfReader(BytesIO(b64decode(result[key])))
        assert sizes(extracted) == [physical[i] for i in selection], key
        assert extracted.page_labels == [labels[i] for i in selection], extracted.page_labels
        assert bookmarks(extracted) == outline, (key, bookmarks(extracted))
    [page] = PdfReader(BytesIO(b64decode(result["resized"]))).pages
    [annotation] = page["/Annots"]
    note = annotation.get_object()
    assert note["/Rect"] == [40, 80, 300, 140]
    assert note["/DA"] == "/Helv 24 Tf 0 g"
    assert note["/DS"] == "font-size:22pt"
    assert note["/RC"] == '<body xmlns="http://www.w3.org/1999/xhtml" style="font-size:20pt"><p>Été</p></body>'
    print("pypdf verified page labels, reordered pages, nested bookmarks and resized FreeText defaults.")


if __name__ == "__main__":
    main()
