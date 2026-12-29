"""Reopen editable PDF-to-Word exports and check merged headers across pages."""

from io import BytesIO
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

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
        "Batch41\nBatch42\nBatch43\nBatch44",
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


def verify_headers(fixture):
    source = subprocess.check_output(["node", fixture, "--headers"], timeout=30)
    report = Document(BytesIO(source))
    table, = report.tables
    assert not table.autofit
    assert [c.width.twips for c in table.columns] == [2808, 2808, 3744]
    assert [c.text for c in table.rows[0].cells] == ["Station", "Readings", "Readings"]
    assert [c.text for c in table.rows[1].cells] == ["Station", "From", "To"]
    codes = [f"R{i:03d}" for i in range(63)]
    assert [row.cells[0].text for row in table.rows[2:]] == codes
    for i, row in enumerate(table.rows):
        flags = row._tr.xpath('./w:trPr/w:tblHeader[not(@w:val="off" or @w:val="false" or @w:val="0")]')
        assert bool(flags) == (i < 2), i
        # The control retains both merges but turns off repetition.
        for flag in flags:
            flag.getparent().remove(flag)
    print("python-docx verified two merged header rows, fixed column widths and 63 station records.")
    if os.environ.get("STRATA_OFFICE_RENDER") != "1":
        return
    with TemporaryDirectory() as folder:
        work = Path(folder)
        (work / "repeat.docx").write_bytes(source)
        report.save(work / "once.docx")
        subprocess.run([
            "soffice", "-env:UserInstallation=" + (work / "profile").as_uri(), "--headless", "--norestore",
            "--convert-to", "pdf", "repeat.docx", "once.docx",
        ], cwd=work, check=True, timeout=45)
        for name in ("repeat", "once"):
            text = subprocess.check_output(["pdftotext", "-layout", work / f"{name}.pdf", "-"], timeout=15).decode()
            # Let the installed fonts determine the page breaks.
            pages = [page.split() for page in text.split("\f") if page.strip()]
            assert len(pages) >= 2 and re.findall(r"\bR\d{3}\b", text) == codes, name
            for index, words in enumerate(pages):
                expected = int(index == 0 or name == "repeat")
                for label in ("Station", "Readings", "From", "To"):
                    assert words.count(label) == expected, (name, index, label)
    print("LibreOffice and Poppler confirmed both headers on every page and detected disabled repetition.")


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
    verify_headers(fixture)


if __name__ == "__main__":
    main()
