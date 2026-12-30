"""Generate and reopen local OpenDocument inputs for the Office preflight.

Run with /usr/bin/python3 -I so the script name cannot shadow the odf package.
"""

from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from odf import dc, draw, presentation, style, table, text
from odf.opendocument import OpenDocumentPresentation, OpenDocumentSpreadsheet, OpenDocumentText, load


def add_style(parent, name, properties, family="paragraph"):
    item = style.Style(name=name, family=family) if name else style.DefaultStyle(family=family)
    item.addElement(style.TextProperties(**properties))
    parent.addElement(item)


def text_box(parent, paragraph):
    frame = draw.Frame(width="9cm", height="2cm", x="3cm", y="1cm")
    box = draw.TextBox()
    box.addElement(paragraph)
    frame.addElement(box)
    parent.addElement(frame)


def body(doc, ext, attrs, slides, notes, placement):
    if ext == "odt":
        if placement == "empty":
            doc.text.addElement(text.P(stylename="Earlier"))
        if placement == "span":
            paragraph = text.P()
            paragraph.addElement(text.Span(text="Observation", **attrs))
            doc.text.addElement(paragraph)
        else:
            doc.text.addElement(text.P(text="Observation", **attrs))
        if placement == "order":
            doc.text.addElement(text.P(text="Beobachtung", stylename="Earlier"))
    elif ext == "ods":
        sheet = table.Table(name="Measurements")
        row = table.TableRow()
        cell = table.TableCell(valuetype="string", **(attrs if placement == "cell" else {}))
        cell.addElement(text.P(text="Observation", **({} if placement == "cell" else attrs)))
        row.addElement(cell)
        sheet.addElement(row)
        doc.spreadsheet.addElement(sheet)
    else:
        layout = style.PageLayout(name="Slide")
        layout.addElement(style.PageLayoutProperties(pagewidth="28cm", pageheight="21cm", printorientation="landscape"))
        doc.automaticstyles.addElement(layout)
        doc.masterstyles.addElement(style.MasterPage(name="Basic", pagelayoutname="Slide"))
        for i in range(1, slides + 1):
            page = draw.Page(name=f"Observation {i}", masterpagename="Basic")
            doc.presentation.addElement(page)
            text_box(page, text.P(text=f"Observation {i}", **attrs))
            if notes:
                note = presentation.Notes()
                note.addElement(draw.PageThumbnail(pagenumber=i))
                text_box(note, text.P(text=f"Presenter note {i}"))
                page.addElement(note)


def declare_odf13(path):
    # odfpy writes 1.2. Use the same text properties under the 1.3 version
    # declarations as well, preserving entry order and the stored mimetype.
    with ZipFile(BytesIO(path.read_bytes())) as source, ZipFile(path, "w") as target:
        for item in source.infolist():
            data = source.read(item)
            if item.filename == "META-INF/manifest.xml":
                data = data.replace(b"<manifest:manifest ", b'<manifest:manifest manifest:version="1.3" ', 1)
            elif item.filename.endswith(".xml"):
                assert b'office:version="1.2"' in data
                data = data.replace(b'office:version="1.2"', b'office:version="1.3"', 1)
            target.writestr(item, data)


def sample(path, language, *, applied=None, default=None, named=False, unused=False,
           metadata=None, slides=0, notes=False, newer=False, placement="paragraph"):
    ext = path.suffix[1:]
    doc = {"odt": OpenDocumentText, "ods": OpenDocumentSpreadsheet, "odp": OpenDocumentPresentation}[ext]()
    if metadata:
        doc.meta.addElement(dc.Language(text=metadata))
    if unused:
        add_style(doc.styles, "Unused", {"language": "sv", "country": "SE"})
    if default:
        add_style(doc.styles, None, default)
    if placement in ("empty", "order"):
        add_style(doc.styles, "Earlier", {"language": "de", "country": "AT"})
    if applied:
        family = {"span": "text", "cell": "table-cell"}.get(placement, "paragraph")
        add_style(doc.styles if named else doc.automaticstyles, "Body", applied, family)
    if placement == "inherited":
        doc.automaticstyles.addElement(style.Style(name="Child", family="paragraph", parentstylename="Body"))
    reference = "Child" if placement == "inherited" else "Body"
    body(doc, ext, {"stylename": reference} if applied else {}, slides, notes, placement)
    doc.save(str(path))
    if newer:
        declare_odf13(path)

    # Verify the independent writer actually persisted the relevant inputs.
    parsed = load(str(path))
    pages = parsed.getElementsByType(draw.Page)
    assert len(pages) == slides
    assert len(parsed.getElementsByType(presentation.Notes)) == (slides if notes else 0)
    assert len(parsed.getElementsByType(draw.PageThumbnail)) == (slides if notes else 0)
    assert [str(node) for node in parsed.getElementsByType(dc.Language)] == ([metadata] if metadata else [])
    target = {"span": text.Span, "cell": table.TableCell}.get(placement, text.P)
    nodes = parsed.getElementsByType(target)
    if placement == "empty":
        assert not str(nodes[0]) and nodes[0].getAttribute("stylename") == "Earlier"
    if placement == "order":
        assert str(nodes[1]) and nodes[1].getAttribute("stylename") == "Earlier"
    assert nodes[1 if placement == "empty" else 0].getAttribute("stylename") == (reference if applied else None)
    styles = {node.getAttribute("name"): node for node in parsed.getElementsByType(style.Style)}
    assert ("Unused" in styles) == unused
    if placement == "inherited":
        assert styles["Child"].getAttribute("parentstylename") == "Body"
    if applied:
        assert styles["Body"].parentNode.tagName == ("office:styles" if named else "office:automatic-styles")
        check_properties(styles["Body"], applied)
    if default:
        check_properties(parsed.getElementsByType(style.DefaultStyle)[0], default)
    return {"name": path.name, "language": language, "slides": len(pages), "notes": notes}


def check_properties(node, properties):
    [stored] = node.getElementsByType(style.TextProperties)
    for key, value in properties.items():
        assert stored.getAttribute(key) == value


def numbered(folder):
    # Writer ignores a high restart even on a numbered paragraph outside a list.
    # A normal continuation can cross the limit and a low start overrides a style.
    for name, default, starts, blocked in [
        ("restart", 1, [12, 32768], True),
        ("default", 654321, [None], True),
        ("continued", 1, [32767, None], False),
        ("overridden", 654321, [9, None], False),
    ]:
        path = folder / ("numbered-" + name + ".odt")
        doc = OpenDocumentText()
        numbers = text.ListStyle(name="Numbers")
        numbers.addElement(text.ListLevelStyleNumber(level="1", numformat="1", startvalue=str(default)))
        doc.automaticstyles.addElement(numbers)
        for start in starts:
            attrs = {} if start is None else {"startvalue": str(start)}
            para = text.NumberedParagraph(level="1", listid="Survey", stylename="Numbers", **attrs)
            para.addElement(text.P(text="Record"))
            doc.text.addElement(para)
        doc.save(str(path))
        actual = load(str(path))
        [level] = actual.getElementsByType(text.ListLevelStyleNumber)
        assert int(level.getAttribute("startvalue")) == default
        items = actual.getElementsByType(text.NumberedParagraph)
        assert [item.getAttribute("startvalue") for item in items] == [
            str(start) if start is not None else None for start in starts
        ]
        yield {"name": path.name, "blocked": blocked}


def continued_lists(folder):
    # Writer resumes the previous list by style, or a named list across styles.
    for name, previous, by_id, blocked in [
        ("first", None, False, True),
        ("different", "Low", False, True),
        ("same", "High", False, False),
        ("explicit", "Low", True, False),
    ]:
        path = folder / ("continued-" + name + ".odt")
        doc = OpenDocumentText()
        for label, start in [("Low", "9"), ("High", "654321")]:
            numbers = text.ListStyle(name=label)
            numbers.addElement(text.ListLevelStyleNumber(level="1", numformat="1", startvalue=start))
            doc.styles.addElement(numbers)
        if previous:
            first = text.List(stylename=previous, id="Initial")
            item = text.ListItem(startvalue="7")
            item.addElement(text.P(text="Initial record"))
            first.addElement(item)
            doc.text.addElement(first)
        attrs = {"continuelist": "Initial"} if by_id else {"continuenumbering": "true"}
        last = text.List(stylename="High", **attrs)
        item = text.ListItem()
        item.addElement(text.P(text="Next record"))
        last.addElement(item)
        doc.text.addElement(last)
        doc.save(str(path))
        actual = load(str(path))
        levels = actual.getElementsByType(text.ListLevelStyleNumber)
        assert {level.parentNode.getAttribute("name"): level.getAttribute("startvalue") for level in levels} == {
            "Low": "9", "High": "654321",
        }
        lists = actual.getElementsByType(text.List)
        assert [node.getAttribute("stylename") for node in lists] == ([previous] if previous else []) + ["High"]
        assert all(lists[-1].getAttribute(key) == value for key, value in attrs.items())
        if previous:
            assert lists[0].getAttribute("id") == "Initial"
            assert lists[0].getElementsByType(text.ListItem)[0].getAttribute("startvalue") == "7"
        yield {"name": path.name, "blocked": blocked}


def calc_sheets(folder):
    path = folder / "review.ods"
    doc = OpenDocumentSpreadsheet()
    add_style(doc.automaticstyles, "Draft", {"language": "de", "country": "DE"}, "table-cell")
    add_style(doc.automaticstyles, "Main", {"language": "fr", "country": "CA"}, "table-cell")
    hidden = style.Style(name="Hidden", family="table")
    hidden.addElement(style.TableProperties(display=False))
    doc.automaticstyles.addElement(hidden)

    def row(sheet, visibility="visible", draft=True):
        item = table.TableRow(visibility=visibility)
        if sheet.getAttribute("name") == "Public":
            leading = table.TableCell(valuetype="string", stylename="Draft", numbercolumnsrepeated=2)
            leading.addElement(text.P(text="Entwurf"))
            item.addElement(leading)
        cell = table.TableCell(valuetype="string", stylename="Draft" if draft else "Main")
        cell.addElement(text.P(text="Entwurf" if draft else "Bonjour"))
        item.addElement(cell)
        sheet.addElement(item)

    for name, attrs in [("Notes", {"stylename": "Hidden"}), ("Review", {"print": False}), ("Public", {})]:
        sheet = table.Table(name=name, **attrs)
        if name == "Public":
            sheet.addElement(table.TableColumn(visibility="collapse", numbercolumnsrepeated=2))
        sheet.addElement(table.TableColumn())
        if name == "Public":
            row(sheet, "collapse")
            row(sheet, "filter")
        row(sheet, draft=name != "Public")
        doc.spreadsheet.addElement(sheet)
    doc.save(str(path))
    parsed = load(str(path))
    notes, review, public = parsed.getElementsByType(table.Table)
    leading, _ = public.getElementsByType(table.TableColumn)
    assert leading.getAttribute("visibility") == "collapse" and leading.getAttribute("numbercolumnsrepeated") == "2"
    assert notes.getAttribute("stylename") == "Hidden" and review.getAttribute("print") == "false"
    [properties] = parsed.getElementsByType(style.TableProperties)
    assert properties.getAttribute("display") == "false"
    rows = parsed.getElementsByType(table.TableRow)
    assert [r.getAttribute("visibility") for r in rows] == ["visible", "visible", "collapse", "filter", "visible"]
    return path


def calc_area(folder):
    path = folder / "area.ods"
    doc = OpenDocumentSpreadsheet()
    add_style(doc.automaticstyles, "Draft", {"language": "de", "country": "DE"}, "table-cell")
    add_style(doc.automaticstyles, "Main", {"language": "fr", "country": "CA"}, "table-cell")
    area = "'Field notes'.B1:'Field notes'.B1"
    sheet = table.Table(name="Field notes", printranges=area)
    doc.spreadsheet.addElement(sheet)
    row = table.TableRow()
    for name, word in [("Draft", "Entwurf"), ("Main", "Bonjour")]:
        sheet.addElement(table.TableColumn(defaultcellstylename=name))
        cell = table.TableCell(valuetype="string")
        cell.addElement(text.P(text=word))
        row.addElement(cell)
    sheet.addElement(row)
    doc.save(str(path))
    saved, = load(str(path)).getElementsByType(table.Table)
    assert saved.getAttribute("printranges") == area
    assert [item.getAttribute("defaultcellstylename") for item in saved.getElementsByType(table.TableColumn)] == ["Draft", "Main"]
    return path


def cases(folder):
    yield {"name": calc_area(folder).name, "language": "fr-CA", "fitLanguage": "de-DE", "slides": 0}
    yield {"name": calc_sheets(folder).name, "language": "fr-CA", "fitLanguage": "de-DE", "slides": 0}
    yield from numbered(folder)
    yield from continued_lists(folder)
    french = {"language": "fr", "country": "CA"}
    german = {"language": "de", "country": "AT"}
    latin = {"rfclanguagetag": "sr-Latn-RS"}
    yield sample(folder / "automatic.odt", "fr-CA", applied=french)
    yield sample(folder / "automatic.ods", "fr-CA", applied=french)
    yield sample(folder / "cell.ods", "fr-CA", applied=french, placement="cell")
    yield sample(folder / "span.odt", "fr-CA", applied=french, placement="span")
    yield sample(folder / "inherited.odt", "fr-CA", applied=french, named=True, unused=True, placement="inherited")
    yield sample(folder / "empty.odt", "fr-CA", applied=french, named=True, placement="empty")
    yield sample(folder / "named-order.odt", "fr-CA", applied=french, named=True, placement="order")
    yield sample(folder / "named.odt", "fr-CA", applied=french, named=True, unused=True)
    yield sample(folder / "override.odt", "fr-CA", applied=french, default=german, unused=True)
    yield sample(folder / "default.odt", "de-AT", default=german, unused=True)
    yield sample(folder / "unused.odt", None, unused=True)
    yield sample(folder / "unspecified.ods", None, metadata="und", default={"language": "none"})
    yield sample(folder / "script.ods", "sr-Latn-RS", default={"language": "sr", "script": "Latn", "country": "RS"})
    yield sample(folder / "rfc12.odt", "sr-Latn-RS", default=latin)
    yield sample(folder / "rfc13.odt", "sr-Latn-RS", applied=latin, newer=True)
    for notes in (False, True):
        yield sample(folder / f"single-{notes}.odp", "fr-CA", applied=french, slides=1, notes=notes)
        yield sample(folder / f"deck-{notes}.odp", "en-AU", applied=french, default=german,
                     metadata="en-AU", slides=3, notes=notes)


def rendered_languages(folder):
    """Compare language selection with the words LibreOffice actually prints."""
    files = [(calc_sheets(folder), True), (calc_area(folder), True)]
    for extension in ["odt", "odp"]:
        for hidden in (False, True):
            doc = OpenDocumentText() if extension == "odt" else OpenDocumentPresentation()
            add_style(doc.styles, "Draft", {"language": "de", "country": "DE"})
            add_style(doc.styles, "Main", {"language": "fr", "country": "CA"})
            first = text.P(stylename="Draft", text="Entwurf")
            last = text.P(stylename="Main", text="Bonjour")
            if extension == "odt":
                section = text.Section(name="Review", display="none" if hidden else "true")
                section.addElement(first)
                doc.text.addElement(section)
                doc.text.addElement(last)
            else:
                layout = style.PageLayout(name="Slide")
                layout.addElement(style.PageLayoutProperties(pagewidth="28cm", pageheight="21cm"))
                doc.automaticstyles.addElement(layout)
                doc.masterstyles.addElement(style.MasterPage(name="Basic", pagelayoutname="Slide"))
                screen = style.Style(name="Review", family="drawing-page")
                screen.addElement(style.DrawingPageProperties(visibility="hidden" if hidden else "visible"))
                doc.automaticstyles.addElement(screen)
                for index, paragraph in enumerate([first, last]):
                    page = draw.Page(name=f"Slide {index + 1}", masterpagename="Basic")
                    if index == 0:
                        page.setAttribute("stylename", screen)
                    text_box(page, paragraph)
                    doc.presentation.addElement(page)
            path = folder / f"{extension}-review-{hidden}.{extension}"
            doc.save(str(path))
            files.append((path, hidden))
    subprocess.run([
        "soffice", "-env:UserInstallation=" + (folder / "profile").as_uri(), "--headless",
        "--norestore", "--convert-to", "pdf", "--outdir", folder, *(path for path, _ in files),
    ], check=True, timeout=90)
    for path, hidden in files:
        output = subprocess.check_output(["pdftotext", path.with_suffix(".pdf"), "-"], timeout=15).decode("utf-8")
        words = output.split()
        if path.suffix == ".ods":
            # Ignore Calc's sheet names and page numbers. Whole-sheet export
            # includes hidden and unprinted tabs but still skips hidden rows and columns.
            assert [w for w in words if w in ("Entwurf", "Bonjour")] == ["Bonjour"], words
            subprocess.run([
                "soffice", "-env:UserInstallation=" + (folder / "profile").as_uri(), "--headless",
                "--norestore", "--convert-to", 'pdf:calc_pdf_Export:{"SinglePageSheets":{"type":"boolean","value":"true"}}',
                "--outdir", folder, path,
            ], check=True, timeout=90)
            fit = subprocess.check_output(["pdftotext", path.with_suffix(".pdf"), "-"], timeout=15).decode("utf-8")
            draft_count = 1 if path.name == "area.ods" else 2
            assert fit.split() == ["Entwurf"] * draft_count + ["Bonjour"], fit
            yield {"name": path.name, "language": "fr-CA", "fitLanguage": "de-DE", "slides": 0}
            continue
        assert words == (["Bonjour"] if hidden else ["Entwurf", "Bonjour"]), (path.name, words)
        yield {"name": path.name, "language": "fr-CA" if words[0] == "Bonjour" else "de-DE",
               "slides": len(load(str(path)).getElementsByType(draw.Page))}


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        generate = rendered_languages if sys.argv[1:] == ["--render"] else cases
        inputs = list(generate(Path(directory)))
        assert len({case["name"] for case in inputs}) == len(inputs)
        subprocess.run(
            ["node", Path(__file__).with_suffix(".mjs"), directory],
            input=json.dumps(inputs), text=True, check=True, timeout=30,
        )
