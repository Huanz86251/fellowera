"""Read catalog and page file associations that pdfdetach cannot list."""

from base64 import b64decode
from io import BytesIO
import json
import sys

from pypdf import PdfReader
from pypdf.generic import IndirectObject


def associations(owner, payloads, names):
    # Several entries have the same display name. Identify them by their exact bytes.
    refs = {}
    for ref in owner["/AF"]:
        assert isinstance(ref, IndirectObject)
        spec = ref.get_object()
        streams = spec["/EF"]
        data = streams["/F"].get_data()
        assert data == streams["/UF"].get_data()
        key = payloads[data]
        assert key not in refs, key
        assert spec["/F"] == spec["/UF"] == names[key], key
        assert spec["/AFRelationship"] == ("/Data" if key == "gauge" else "/Supplement"), key
        refs[key] = ref
    return refs


def main():
    fixture = json.load(sys.stdin)
    revisions = fixture["revisions"]
    original, gauge, pin = fixture["duplicateName"], fixture["gauge"], fixture["pin"]
    expected = {
        "original": (original, original),
        "renamed-pin": (original, pin),
        "renamed-document": (gauge, pin),
        "remaining-pins": (gauge, pin),
    }
    assert revisions.keys() == expected.keys(), list(revisions)
    contents = fixture["attachmentText"]
    payloads = {contents[key].encode(): key for key in ("associated", "gauge", "pin")}
    for stage, (document_name, pin_name) in expected.items():
        reader = PdfReader(BytesIO(b64decode(revisions[stage], validate=True)), strict=True)
        names = {"associated": original, "gauge": document_name, "pin": pin_name}
        catalog = associations(reader.root_object, payloads, names)
        page = associations(reader.pages[1], payloads, names)
        assert catalog.keys() == {"gauge", "associated"}, stage
        assert "/AF" not in reader.pages[0], stage
        assert page.keys() == {"associated", "pin"}, stage
        # Compare indirect references within this revision, even if a save renumbers them.
        assert catalog["associated"] == page["associated"], stage
        pins = {
            annot["/NM"]: annot.raw_get("/FS")
            for sheet in reader.pages for ref in sheet["/Annots"]
            if (annot := ref.get_object()).get("/Subtype") == "/FileAttachment"
        }
        assert page["pin"] == pins["inspection-pin"], stage
        assert page["associated"] not in pins.values(), stage
        embedded = {item.name: item.pdf_object.indirect_reference for item in reader.attachment_list}
        assert catalog["associated"] not in embedded.values(), stage
        if stage == "remaining-pins":
            assert not embedded, stage
        else:
            assert catalog["gauge"] == embedded["gauge-records"], stage
        assert reader.get_destination_page_number(reader.named_destinations["north-station"]) == 1, stage
        assert reader.get_fields()["Retained ID"]["/V"] == "G-007", stage

        # Drop just the page link. The file is still reachable from the catalog.
        reader.pages[1]["/AF"].remove(page["associated"])
        missing = associations(reader.pages[1], payloads, names)
        assert missing == {"pin": page["pin"]} and missing != page, stage
        assert associations(reader.root_object, payloads, names) == catalog, stage
    print("pypdf verified shared files, names, relationships, bytes, destination and form across four revisions.")
    print("Detected a missing page association while its catalog reference remained intact.")


if __name__ == "__main__":
    main()
