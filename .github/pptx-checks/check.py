"""Read real drawing and worksheet exports in python-pptx, then edit, save and reopen the drawing."""

from io import BytesIO
from pathlib import Path
import subprocess
import sys
from zipfile import ZipFile

from pptx import Presentation
from pptx.enum.lang import MSO_LANGUAGE_ID
from pptx.util import Inches
from pptx.enum.shapes import MSO_AUTO_SHAPE_TYPE, MSO_SHAPE_TYPE


def cells(table):
    return [[cell.text for cell in row.cells] for row in table.rows]


def verify_diagram(deck, status):
    assert deck.core_properties.title == "Sales & 図"
    assert deck.core_properties.author == "FellowEra"
    overview, details = deck.slides
    assert [overview.name, details.name] == ["Overview", "詳細"]
    for slide in deck.slides:
        assert slide.slide_layout.slide_master is deck.slide_master
        assert len({shape.shape_id for shape in slide.shapes}) == len(slide.shapes)
        assert not any(rel.is_external for rel in slide.part.rels.values())

    edge, start, end, photo, grid = overview.shapes
    back, literal = details.shapes
    assert edge.shape_type == MSO_SHAPE_TYPE.LINE and edge.line.width > 0
    assert start.auto_shape_type == MSO_AUTO_SHAPE_TYPE.RECTANGLE
    assert end.auto_shape_type == MSO_AUTO_SHAPE_TYPE.OVAL
    assert 0 <= start.left < start.left + start.width < end.left < deck.slide_width
    assert " ".join(start.text.splitlines()) == "Review & sign"
    for paragraph in start.text_frame.paragraphs:
        font = paragraph.runs[0].font
        assert font.bold and font.italic and font.underline
    assert end.text == "שלום"
    assert end.text_frame.paragraphs[0].runs[0].font.language_id == MSO_LANGUAGE_ID.NONE
    assert literal.text == "=20/4"

    assert photo.image.size == (6, 6) and photo.image.blob == back.image.blob
    assert start.click_action.target_slide is details
    assert photo.click_action.target_slide is details
    assert back.click_action.target_slide is overview
    table = grid.table
    assert cells(table) == [
        ["Survey <data> · A1–C3", "", ""], [status, "", "A"],
        ["", "", "B"], ["درود", "نتائج", "002"],
    ]
    assert table.cell(0, 0).span_width == 3
    origin = table.cell(1, 0)
    assert origin.is_merge_origin and origin.span_width == origin.span_height == 2
    assert all(table.cell(r, c).is_spanned for r, c in [(1, 1), (2, 0), (2, 1)])
    return origin


def verify_worksheet(deck):
    assert deck.core_properties.title == "Résumé"
    assert [slide.name for slide in deck.slides] == ["B4:D6", "B7:D7"]
    bands = [
        [["East", "02", "12"], ["West", "05", "30"]],
        [["North", "01", "6"]],
    ]
    for slide, rows in zip(deck.slides, bands, strict=True):
        heading, grid = slide.shapes
        assert heading.text == f"Résumé · {slide.name}"
        assert cells(grid.table) == [["Region", "Units", "Total"], *rows]
        assert 0 <= grid.top < grid.top + grid.height <= deck.slide_height


def verify_ranked(deck):
    slide, = deck.slides
    assert slide.name == "A1:E12"
    table = slide.shapes[1].table
    rows = cells(table)
    tickets = [f"EX-{i:03}" for i in range(2, 10)]
    assert [row[0] for row in rows] == ["Ticket", *tickets, "Pending", "Unavailable"]
    assert [row[1] for row in rows[1:4]] == ["90", "90", "999"]
    # Compare the complete set of highlighted tickets, including the tie.
    for column, color, expected in [
        (1, "DEC0FF", ["EX-002", "EX-003"]),
        (2, "FFE6AA", ["EX-008", "EX-009"]),
        (3, "BDEBD4", ["EX-003", "EX-004", "EX-005"]),
        (4, "A8DCED", ["EX-004", "EX-005"]),
    ]:
        highlighted = [row[0] for i, row in enumerate(rows) if str(table.cell(i, column).fill.fore_color.rgb) == color]
        assert highlighted == expected, (column, highlighted)


def verify_reordered(folder):
    deck = Presentation()
    for city, language in [("London", MSO_LANGUAGE_ID.ENGLISH_US), ("Paris", MSO_LANGUAGE_ID.FRENCH)]:
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        box = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(4), Inches(1))
        run = box.text_frame.paragraphs[0].add_run()
        run.text = city
        run.font.language_id = language

    # Move the slide in the main list while leaving the ZIP part names alone.
    ids = deck.slides._sldIdLst
    ids.insert(0, ids[1])
    path = folder / "reordered.pptx"
    deck.save(path)
    reopened = Presentation(path)
    assert [slide.shapes[0].text for slide in reopened.slides] == ["Paris", "London"]
    assert reopened.slides[0].shapes[0].text_frame.paragraphs[0].runs[0].font.language_id == MSO_LANGUAGE_ID.FRENCH
    with ZipFile(path) as package:
        assert b"London" in package.read("ppt/slides/slide1.xml")
        assert b"Paris" in package.read("ppt/slides/slide2.xml")
    subprocess.run(["node", Path(__file__).with_name("preflight.mjs"), path], check=True)


def main(folder):
    verify_reordered(folder)
    deck = Presentation(folder / "diagram.pptx")
    merged = verify_diagram(deck, "Approval")
    merged.text = "Signed"
    edited = BytesIO()
    deck.save(edited)
    edited.seek(0)
    verify_diagram(Presentation(edited), "Signed")
    verify_worksheet(Presentation(folder / "worksheet.pptx"))
    verify_ranked(Presentation(folder / "ranked.pptx"))
    print("python-pptx verified hidden rows, ranked highlights, editable shapes, links, images, merged cells, text and repeated worksheet headings.")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
