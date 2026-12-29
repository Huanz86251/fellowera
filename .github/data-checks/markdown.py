"""Check visible Markdown paste text and link resolution against independent reference data."""

from html.entities import html5
import json
from pathlib import Path
import re
import subprocess
import sys
import unicodedata
from urllib.parse import quote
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


def paste_sources(sources):
    requests = "".join(json.dumps({"kind": "markdown", "source": source}) + "\n" for source in sources)
    output = subprocess.run(
        ["node", Path(__file__).with_name("bridge.mjs")], input=requests,
        stdout=subprocess.PIPE, encoding="utf-8", check=True, timeout=45,
    ).stdout
    # splitlines() would also split the JSON strings at Unicode line separators.
    return [json.loads(line)["value"] for line in output.rstrip("\n").split("\n")]


def compare(cases, *, field="text"):
    results = paste_sources(source for _, source, _ in cases)
    for (label, _, expected), value in zip(cases, results, strict=True):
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


def check_gfm_table():
    source = r"""| Item | `h\|i` |
| --- | --- |
| ok | `a\|b` |
| plain | x\|y |
| bold | **`a\|b\|c`** |
| link | [`c\path\|d`](https://example.org/) |
| slashes | `a\\\|b` |
| literal | `a\*b` |
| inline | [go](https://example.org/a\\|b) |
| angle | [go](<https://example.org/a\\\|b>) |
| automatic | <https://example.org/a\\|b> |
| reference | [go][r\\|s] |
| shortcut | [r\\|s] |

[r\|s]: https://example.org/page

Outside `a\|b`."""

    def read(text, kind):
        # Pandoc's LaTeX reader needs a definition for the standard text bar command.
        if kind == "latex":
            text = "\\newcommand{\\textbar}{|}\n" + text
        html = subprocess.check_output(["pandoc", "-f", kind, "-t", "html", "--wrap=none"],
                                       input=text, encoding="utf-8", timeout=10)
        root = ElementTree.fromstring("<root>" + html + "</root>")
        rows = [["".join(cell.itertext()) for cell in row] for row in root.iter("tr")]
        code = ["".join(span.itertext()) for span in root.iter("code")]
        # Pandoc can return literal pipes and backslashes for GFM and percent escapes for LaTeX.
        targets = [quote(link.attrib["href"], safe=":/%") for link in root.iter("a")]
        return rows, code, targets

    expected = read(source, "gfm")
    assert len(expected[0]) == 12 and expected[0][1] == ["ok", "a|b"]
    assert expected[1][-1] == r"a\|b" and len(expected[2]) == 6
    [latex] = paste_sources([source])
    actual = read(latex["source"], "latex")
    assert actual == expected, (expected, actual)
    print("Pandoc verified escaped table pipes, link destinations and literal backslashes outside the table.")


def main():
    corpus = list(paragraphs(sys.argv[1]))
    entities = [(name, f"0&{name}0", f"0{value}0") for name, value in html5.items() if name.endswith(";")]
    links = list(folded_links())
    print(f"Checking {len(corpus)} CommonMark paragraphs, {len(entities)} HTML5 names and {len(links)} folded links.")
    assert len(corpus) == 332 and len(entities) == 2125 and len(links) >= 1530
    check_gfm_table()
    compare(corpus)
    compare(entities)
    compare(links, field="source")


if __name__ == "__main__":
    main()
