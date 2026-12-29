"""Write a synthetic AcroForm with ReportLab and independently read both field exports."""

import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from xml.etree import ElementTree

from reportlab.pdfgen import canvas


def write_form(path):
    pdf = canvas.Canvas(str(path), invariant=1)
    form = pdf.acroForm
    text_fields = [
        ("ID", "", "001347"),
        ("Secret", "password", "private-passcode"),
        ("Reminder", "noExport", "staff-only-note"),
        ("Summary", "multiline", "Line one\nLine two & <three>"),
        ("Fixed", "readOnly", "locked"),
        ("Answer", "", "Café"),
    ]
    for index, (name, flags, value) in enumerate(text_fields):
        form.textfield(name=name, fieldFlags=flags, value=value, x=40, y=755 - index * 46)
    # Use different display labels and export codes, including nonadjacent selected rows.
    form.choice(name="Location", options=[("Brazil", "BR"), ("Canada", "CA")], value="CA", x=40, y=465)
    form.listbox(name="Transport", fieldFlags="multiSelect", value=["A", "W"], x=40, y=375,
                 options=[("Air", "A"), ("Road", "R"), ("Water", "W")])
    form.checkbox(name="Present", checked=True, x=40, y=300)
    form.checkbox(name="Absent", checked=False, x=100, y=300)
    for index, color in enumerate(["Yellow", "Green", "Blue"]):
        form.radio(name="Group", value=color, selected=color == "Blue", x=40 + index * 55, y=246)
    pdf.showPage()
    pdf.save()


def read_xfdf(data):
    ns = "{http://ns.adobe.com/xfdf/}"
    root = ElementTree.fromstring(data)
    assert root.tag == ns + "xfdf"
    [fields] = root.findall(ns + "fields")
    result = {}
    for field in fields:
        assert field.tag == ns + "field"
        name = field.attrib["name"]
        assert name not in result, name
        values = [node.text or "" for node in field.findall(ns + "value")]
        assert values and len(values) == len(field), name
        result[name] = values[0] if len(values) == 1 else values
    return result


def check(folder):
    write_form(folder / "form.pdf")
    subprocess.run(["node", Path(__file__).with_suffix(".mjs"), folder], check=True, timeout=30)
    expected = {
        "ID": "001347", "Summary": "Line one\nLine two & <three>", "Fixed": "locked", "Answer": "Café",
        "Location": "CA", "Transport": ["A", "W"], "Present": True, "Absent": False, "Group": "Blue",
    }
    data = (folder / "fields.json").read_bytes()
    xml = (folder / "fields.xfdf").read_bytes()
    for marker in (b"private-passcode", b"staff-only-note"):
        assert marker not in data and marker not in xml
    actual = json.loads(data)
    assert actual == expected, actual
    assert actual["Present"] is True and actual["Absent"] is False
    fields = read_xfdf(xml)
    assert fields == {**expected, "Present": "Yes", "Absent": "Off"}, fields
    print("Verified nine ReportLab form fields and two exclusions in JSON and XFDF.")


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        check(Path(directory))
