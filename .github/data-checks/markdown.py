"""Check visible Markdown paste text and link resolution against independent reference data."""

from html.entities import html5
import json
from pathlib import Path
import re
import subprocess
import sys
import unicodedata
from xml.etree import ElementTree


def paragraphs(spec):
    for item in json.loads(Path(spec).read_text(encoding="utf-8")):
        # Restrict the comparison to a single paragraph with supported inline
        # markup. FellowEra intentionally keeps raw HTML visible as literal text.
        html = item["html"].strip()
        if not html.startswith("<p>") or not html.endswith("</p>") or "<!" in html or "<?" in html:
            continue
        try:
            paragraph = ElementTree.fromstring(html.replace("<br />", " "))
        except ElementTree.ParseError:
            continue
        if any(node.tag not in {"p", "strong", "em", "a", "code"} or
               (node.tag == "a" and "href" not in node.attrib) for node in paragraph.iter()):
            continue
        yield item["example"], item["markdown"], "".join(paragraph.itertext())


def compare(cases, *, field="text"):
    requests = "".join(json.dumps({"kind": "markdown", "source": source}) + "\n" for _, source, _ in cases)
    output = subprocess.run(
        ["node", Path(__file__).with_name("bridge.mjs")], input=requests,
        stdout=subprocess.PIPE, encoding="utf-8", check=True, timeout=45,
    ).stdout
    # splitlines() would also split the JSON strings at Unicode line separators.
    for (label, _, expected), line in zip(cases, output.rstrip("\n").split("\n"), strict=True):
        value = json.loads(line)["value"]
        actual = value[field] if value else ""
        if normalized(actual) != normalized(expected):
            raise AssertionError(f"{label}: expected {expected!r}, got {actual!r}")


def normalized(text):
    # The editor collapses paragraph whitespace and typesets quotation marks.
    return re.sub(r"[ \t\n\f\r]+", " ", text).strip().replace("“", '"').replace("”", '"')


def folded_links():
    for code in range(sys.maxunicode + 1):
        char = chr(code)
        folded = char.casefold()
        if folded != char:
            yield unicodedata.name(char), f"[go][{char}]\n\n[{folded}]: https://example.org/p", r"\href{https://example.org/p}{go}"


def main():
    corpus = list(paragraphs(sys.argv[1]))
    entities = [(name, f"0&{name}0", f"0{value}0") for name, value in html5.items() if name.endswith(";")]
    links = list(folded_links())
    print(f"Checking {len(corpus)} CommonMark paragraphs, {len(entities)} HTML5 names and {len(links)} folded links.")
    assert len(corpus) == 332 and len(entities) == 2125 and len(links) >= 1530
    compare(corpus)
    compare(entities)
    compare(links, field="source")


if __name__ == "__main__":
    main()
