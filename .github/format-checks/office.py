"""Validate synthetic Office parts with the transitional schemas shipped by Apache POI."""

from copy import deepcopy
from pathlib import Path
import sys
from zipfile import ZipFile

from lxml import etree as xml
from openpyxl import load_workbook


XS = "{http://www.w3.org/2001/XMLSchema}"
XML = "http://www.w3.org/XML/1998/namespace"
MC = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Ignorable"
SHEET = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
PARSER = xml.XMLParser(no_network=True, resolve_entities=False)


def schemas(directory):
    # The hash-checked archive is a data source only. Never load its Java classes.
    with ZipFile(directory / "poi.jar") as archive:
        prefix = "org/apache/poi/schemas/ooxml/src/"
        for name in archive.namelist():
            if name.startswith(prefix) and name.endswith(".xsd"):
                (directory / Path(name).name).write_bytes(archive.read(name))
    result = {}
    for kind in ("sml", "pml", "wml", "dml-main", "opc-relationships"):
        tree = xml.parse(str(directory / f"{kind}.xsd"), PARSER)
        for declaration in tree.getroot().findall(f"{XS}import"):
            if declaration.get("namespace") == XML:
                declaration.set("schemaLocation", "xml.xsd")
        result[kind] = xml.XMLSchema(tree)
    return result


def prepare(root, kind):
    if kind == "sml":
        # The transitional XSD declares t as a simple string. Check the reserved
        # whitespace setting separately and leave the actual cell text intact.
        for text in root.iter(SHEET + "t"):
            mode = text.attrib.pop(f"{{{XML}}}space", None)
            assert mode in (None, "default", "preserve"), f"Invalid xml:space {mode!r}"
    if kind == "wml":
        # Apply the fixture's markup compatibility declaration only to the
        # Word 2013 list extension. Unknown elements still reach the schema.
        ignored = root.attrib.pop(MC, "").split()
        if "w15" in ignored:
            w15 = "http://schemas.microsoft.com/office/word/2012/wordml"
            assert root.nsmap.get("w15") == w15
            for element in root.iter():
                element.attrib.pop(f"{{{w15}}}restartNumberingAfterBreak", None)


def control(schema, root, name):
    broken = deepcopy(root)
    if name == "xl/workbook.xml":
        calc = broken.find(SHEET + "calcPr")
        assert calc is not None and calc.get("fullCalcOnLoad") == "1"
        assert broken.find(SHEET + "extLst") is not None
        broken.append(calc)  # Move after extLst, where a reader might still accept it.
    elif name == "word/document.xml":
        broken.append(deepcopy(broken.find("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}body")))
    else:
        broken.remove(broken[0])  # Remove the required cSld.
    assert not schema.validate(broken), f"Invalid {name} passed the schema"


def check_worksheet(folder):
    workbook = load_workbook(folder / "edited.xlsx", read_only=True)
    try:
        row = next(workbook.active.iter_rows(min_row=2, max_row=2, max_col=2, values_only=True))
        assert row == (" North & West ", 63), f"Edited row lost a value in a namespace-aware reader: {row}"
    finally:
        workbook.close()


def main(folder):
    check_worksheet(folder)
    validators = schemas(folder)
    parts = controls = 0
    for filename, kind, required in (
        ("readings.xlsx", "sml", "xl/workbook.xml"),
        ("edited.xlsx", "sml", "xl/workbook.xml"),
        ("diagram.pptx", "pml", "ppt/slides/slide1.xml"),
        ("worksheet.pptx", "pml", "ppt/slides/slide1.xml"),
        ("report.docx", "wml", "word/document.xml"),
    ):
        with ZipFile(folder / filename) as archive:
            names = archive.namelist()
            assert required in names and "_rels/.rels" in names
            for name in names:
                if name.endswith(".rels"):
                    part = "opc-relationships"
                elif name.startswith(("xl/", "ppt/", "word/")) and name.endswith(".xml"):
                    part = "dml-main" if "/theme/" in name else kind
                else:
                    continue
                root = xml.fromstring(archive.read(name), parser=PARSER)
                prepare(root, part)
                schema = validators[part]
                if not schema.validate(root):
                    raise AssertionError(f"{filename} {name}: {schema.error_log.last_error}")
                parts += 1
                if name == required and filename != "readings.xlsx":
                    control(schema, root, name)
                    controls += 1
    assert controls == 4
    print(f"Apache POI schemas verified {parts} Office XML parts and rejected {controls} invalid controls.")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
