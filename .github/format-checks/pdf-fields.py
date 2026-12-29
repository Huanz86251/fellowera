"""Check both AcroForm exports and optionally refill a different PDF through two independent writers."""

import argparse
import json
import re
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from xml.etree import ElementTree

from reportlab.pdfgen import canvas


def write_form(path, *, target=False):
    pdf = canvas.Canvas(str(path), invariant=1)
    form = pdf.acroForm
    text_fields = [
        ("ID", "", "097531" if target else "001347"),
        ("Secret", "password", "target-passcode" if target else "private-passcode"),
        ("Reminder", "noExport", "retain-note" if target else "staff-only-note"),
        ("Summary", "multiline", "Original" if target else "Line one\nLine two & <three>"),
        ("Fixed", "readOnly", "locked"),
        ("Answer", "", "Before" if target else "Café"),
        ("Clear", "", "Erase this" if target else ""),
    ]
    for index, (name, flags, value) in enumerate(text_fields):
        form.textfield(name=name, fieldFlags=flags, value=value, x=40, y=755 - index * 40)
    # Use different display labels and export codes, including nonadjacent selected rows.
    form.choice(name="Location", options=[("Brazil", "BR"), ("Canada", "CA")], value="BR" if target else "CA", x=40, y=465)
    form.listbox(name="Transport", fieldFlags="multiSelect", value=["R"] if target else ["A", "W"], x=40, y=375,
                 options=[("Air", "A"), ("Road", "R"), ("Water", "W")])
    form.checkbox(name="Present", checked=not target, x=40, y=300)
    form.checkbox(name="Absent", checked=target, x=100, y=300)
    for index, color in enumerate(["Yellow", "Green", "Blue"]):
        form.radio(name="Group", value=color, selected=color == ("Green" if target else "Blue"), x=40 + index * 55, y=246)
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
        "ID": "001347", "Summary": "Line one\nLine two & <three>", "Fixed": "locked", "Answer": "Café", "Clear": "",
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
    print("Verified ten ReportLab form fields and two exclusions in JSON and XFDF.")
    return fields


def read_pdf(folder, filename):
    # The fixture has a multiline field, so read each value up to the next field property.
    dump = subprocess.run(["pdftk", filename, "dump_data_fields_utf8", "output", "-"],
                          cwd=folder, check=True, timeout=20, stdout=subprocess.PIPE, encoding="utf-8").stdout
    values, defaults = {}, {}
    for field in dump.split("---\n")[1:]:
        [name] = re.findall(r"^FieldName: (.*)$", field, flags=re.MULTILINE)
        assert name not in values, name
        rows = re.findall(r"^FieldValue: (.*?)(?=\nField)", field, flags=re.MULTILINE | re.DOTALL)
        values[name] = rows[0] if len(rows) == 1 else rows
        defaults[name] = re.findall(r"^FieldValueDefault: (.*)$", field, flags=re.MULTILINE)
    return values, defaults


def refill(folder, fields):
    write_form(folder / "target.pdf", target=True)
    for name, source in [("recipient", "fields"), ("incomplete", "incomplete")]:
        subprocess.run(["pdftk", "target.pdf", "fill_form", source + ".xfdf", "output", name + ".pdf", "dont_ask"],
                       cwd=folder, check=True, timeout=20)
    subprocess.run(["node", Path(__file__).with_suffix(".mjs"), folder, "--refill"], check=True, timeout=30)
    expected = {**fields, "Secret": "target-passcode", "Reminder": "retain-note"}
    _, defaults = read_pdf(folder, "target.pdf")
    for name in ["recipient.pdf", "editor.pdf"]:
        actual, after = read_pdf(folder, name)
        assert actual == expected, (name, actual)
        assert defaults == after, (name, after)
    incomplete, _ = read_pdf(folder, "incomplete.pdf")
    assert incomplete == {**expected, "Transport": "W", "Clear": "Erase this"}, incomplete
    print("pdftk and FellowEra matched nine updates, three retained values and both incomplete-fill controls.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--refill", action="store_true", help="Fill a second PDF with pdftk-java and the editor")
    args = parser.parse_args()
    with TemporaryDirectory() as directory:
        exported = check(Path(directory))
        if args.refill:
            refill(Path(directory), exported)
