"""Open the PDF-to-Word export in python-docx, edit a merged cell and reopen it."""

from io import BytesIO
from pathlib import Path
import subprocess

from docx import Document
from docx.oxml.ns import qn


def verify(report, merged):
    assert report.core_properties.title == "Report & 図"
    assert report.core_properties.author == "FellowEra"
    paragraphs = report.paragraphs
    assert [p.style.name for p in paragraphs[:2]] == ["Title", "Heading 1"]
    assert [p.text for p in paragraphs if p.text] == [
        "Inspection & repair", "Readings", "Details results unselected plain",
        "مكتب PDF ۱۲٫۵", "Keep {source-list-1-0} and {{default-bullet-numbering-0}}",
        "Check the totals.", "Text recognized from PDF page 4", " Café <δ>\nApproved 🧪 ",
    ]
    fonts = report.styles.element.xpath("./w:docDefaults/w:rPrDefault/w:rPr/w:rFonts")[0]
    assert fonts.get(qn("w:ascii")) == "Arial"
    assert fonts.get(qn("w:eastAsia")) == "Microsoft YaHei"
    assert paragraphs[3]._p.xpath("./w:pPr/w:bidi")
    assert len(report.element.xpath("//w:br[@w:type='page']")) == 2
    assert report.element.xpath("//w:bookmarkStart/@w:name") == ["source_page_1", "source_page_3", "source_page_4"]
    external, internal = paragraphs[2].hyperlinks
    assert external.url == "https://example.org/inspect?a=2&b=3#notes"
    assert internal.address == "" and internal.fragment == "source_page_4"
    assert [rel.target_ref for rel in report.part.rels.values() if rel.is_external] == [external.address]

    ids = [p._p.pPr.numPr.numId.val for p in paragraphs[4:6]]
    assert ids[0] == ids[1]
    numbering = report.part.numbering_part.element
    assert numbering.xpath(f"./w:num[@w:numId='{ids[0]}']/w:lvlOverride/w:startOverride/@w:val") == ["5"]
    table, = report.tables
    assert [[cell.text for cell in row.cells] for row in table.rows] == [
        ["Reference", "Station", "Total"], [merged, merged, "14"], [merged, merged, ""],
    ]
    picture, = report.inline_shapes
    assert picture.width * 3 == picture.height * 4 > 0
    assert picture._inline.docPr.get("descr") == "Image from PDF page 4"


def main():
    fixture = Path(__file__).with_name("export.mjs")
    export = subprocess.run(["node", fixture], check=True, stdout=subprocess.PIPE, timeout=30)
    report = Document(BytesIO(export.stdout))
    verify(report, "00042 東京\nClosed")
    report.tables[0].cell(2, 1).text = "Updated"
    edited = BytesIO()
    report.save(edited)
    edited.seek(0)
    verify(Document(edited), "Updated")
    print("python-docx verified editable merges, text, fonts, numbering, links, bookmarks, page breaks and images.")


if __name__ == "__main__":
    main()
