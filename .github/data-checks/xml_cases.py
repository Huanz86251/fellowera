"""Check XML fragments inside JSON against the W3C XML 1.0 suite, without extracting files."""

from collections import Counter
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
from xml.etree import ElementTree


def cases(archive):
    # Restrict reads to two manifests, standalone XMLTEST files and Namespaces 1.0.
    groups = {"xmlconf/xmltest/": "xmltest.xml", "xmlconf/eduni/namespaces/1.0/": "rmt-ns10.xml"}
    with tarfile.open(archive, "r:gz") as data:
        files = {item.name: data.extractfile(item).read() for item in data
                 if item.isfile() and item.size <= 131072 and re.fullmatch(
                     r"xmlconf/(?:xmltest/(?:xmltest|(?:not-wf|valid)/sa/(?:out/)?\d+a?)|"
                     r"eduni/namespaces/1\.0/(?:rmt-ns10|\d+))\.xml", item.name)}

    for root, manifest in groups.items():
        for test in ElementTree.fromstring(files[root + manifest]).iter("TEST"):
            path = root + test.attrib["URI"]
            if path not in files or test.get("NAMESPACE") == "no":
                continue
            name = test.attrib["ID"]
            # Most reference outputs are standalone XML. Four retain a notation
            # declaration and must still be blocked, just like the DTD inputs.
            if test.get("TYPE") == "valid" and test.get("OUTPUT"):
                reference = files[root + test.attrib["OUTPUT"]].decode()
                yield name + "-output", "xml-doctype" if "<!DOCTYPE" in reference else "format", reference
            try:
                text = files[path].decode()
            except UnicodeDecodeError:
                continue  # The viewer receives Unicode strings from JSON, not encoded XML files.
            if "\0" in text:
                continue
            if test.get("TYPE") == "valid" and "<!DOCTYPE" in text:
                yield name, "xml-doctype", text
            if test.get("TYPE") == "not-wf" and "<!DOCTYPE" not in text:
                if re.search(r"^<\?xml[^>]+encoding=", text) and not re.search("utf-8", text, re.I):
                    continue
                yield name, "xml-syntax", text


def main():
    samples = list(cases(sys.argv[1]))
    requests = "".join(json.dumps({"kind": "xml", "source": text}) + "\n" for _, _, text in samples)
    output = subprocess.run(["node", Path(__file__).with_name("bridge.mjs")], check=True,
                            input=requests, text=True, capture_output=True, timeout=45)
    for (name, expected, source), response in zip(samples, output.stdout.splitlines(), strict=True):
        result = json.loads(response)
        if expected != "format":
            assert result == {"issue": expected}, (name, expected, result)
        else:
            assert "value" in result, (name, result)
            first, second = result["value"]
            assert first == second, (name, "unstable formatting")
            # Whitespace between elements can change. Character references,
            # namespaces, nonblank text and attribute values must still agree.
            assert structure(source) == structure(first), (name, "changed XML")
    counts = Counter(expected for _, expected, _ in samples)
    assert counts == {"format": 115, "xml-syntax": 100, "xml-doctype": 127}, counts
    print("W3C XML 1.0 reference outputs, malformed inputs and blocked DTDs", dict(counts))


def structure(text):
    def element(node):
        return (node.tag, node.attrib, significant(node.text), [(element(c), significant(c.tail)) for c in node])

    def significant(value):
        return value if value and value.strip(" \t\r\n") else ""

    parser = ElementTree.XMLParser(target=ElementTree.TreeBuilder(insert_comments=True, insert_pis=True))
    return element(ElementTree.fromstring(text, parser))


if __name__ == "__main__":
    main()
