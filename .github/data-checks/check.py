"""Cross-check FellowEra's converters with independent readers and writers."""

from calendar import isleap
import csv
from decimal import Decimal, ROUND_HALF_UP, localcontext
from fractions import Fraction
import io
from itertools import product
import json
from pathlib import Path
from select import select
import subprocess
import tempfile
from xml.etree import ElementTree

from babel import Locale, numbers
from babel.core import get_global
from cmarkgfm import github_flavored_markdown_to_html
from hypothesis import example, given, settings, strategies as st
from hypothesis.configuration import set_hypothesis_home_dir
from jsonpatch import apply_patch
from jsonpointer import JsonPointer, resolve_pointer, set_pointer
from jsonschema import Draft4Validator, Draft7Validator, Draft201909Validator, Draft202012Validator
from pybtex.database import BibliographyData, Entry, Person, parse_string
import rispy
from ruamel.yaml import YAML
from stdnum import isbn, issn


# Fixed generation under the pinned wheels. Hypothesis shrinks any disagreement.
cases = settings(max_examples=100, derandomize=True, database=None, deadline=None)
fields = st.one_of(st.sampled_from([
    "", " ", "001", "1", "🧪", "e\u0301", "غيوم", "東京", "\ufeff", "\t", "\r\n",
    "\x85", "\u2028", "\u2029", "\x00", "null", "NO", "2024-03-01", "true",
    "<<", "~", "/", "~1", "-", "a/b ~0", "a,\tb;", '"note"', "#", "constructor", "__proto__",
]), st.text(max_size=12))


def canonical(data):
    # Python's direct equality treats True as equal to 1.
    return json.dumps(data, sort_keys=True, allow_nan=False)


def call(bridge, *, issue=None, **request):
    print(json.dumps(request), file=bridge.stdin, flush=True)
    if not select([bridge.stdout], [], [], 15)[0]:
        bridge.kill()
        raise TimeoutError(f"Timed out waiting for the {request['kind']} conversion")
    line = bridge.stdout.readline()
    if not line:
        raise RuntimeError(f"Node closed the bridge during {request['kind']} conversion")
    reply = json.loads(line)
    if issue:
        assert reply == {"issue": issue}, reply
    else:
        assert "value" in reply, reply
        return reply["value"]


@cases
@example(key="<<", text="\u0085\u2028", number=10**30)
@given(key=fields, text=fields, number=st.integers(-(10**30), 10**30))
def check_yaml(bridge, key, text, number):
    value = {key: [text, number, None, False, True, {"id": "001"}]}
    yaml = YAML(typ="safe", pure=True)
    emitted = call(bridge, kind="yaml", source=canonical(value), format="json")
    assert canonical(yaml.load(emitted)) == canonical(value)

    # Escapes avoid relying on a reader's treatment of literal line separators.
    yaml.allow_unicode = False
    stream = io.StringIO()
    yaml.dump(value, stream)
    imported = call(bridge, kind="yaml", source=stream.getvalue(), format="yaml")
    assert canonical(json.loads(imported)) == canonical(value)


@cases
@example(rows=[['\ufeffID', 'a,"b"'], ['\r\nx🧪', '']], separator=',', size=1, quote_all=False)
@given(rows=st.lists(st.lists(fields, min_size=1, max_size=5), min_size=1, max_size=5),
       separator=st.sampled_from([",", ";", "\t"]), size=st.integers(1, 10), quote_all=st.booleans())
def check_csv(bridge, rows, separator, size, quote_all):
    stream = io.StringIO(newline="")
    quoting = csv.QUOTE_ALL if quote_all else csv.QUOTE_MINIMAL
    csv.writer(stream, delimiter=separator, quoting=quoting).writerows(rows)
    result = call(bridge, kind="csv", source="\ufeff" + stream.getvalue(), rows=rows, separator=separator, size=size)
    assert result["parsed"] == rows
    assert list(csv.reader(io.StringIO(result["encoded"], newline=""), delimiter=separator, strict=True)) == rows


@cases
@example(rows=[["Last, First"], ["Fox, Grey"]])
@example(rows=[["A;B"], ["C;D"]])
@example(rows=[["Count"], [""]])
@given(rows=st.integers(1, 5).flatmap(
    lambda width: st.lists(st.lists(fields, min_size=width, max_size=width), min_size=1, max_size=5)))
def check_table_clipboard(bridge, rows):
    result = call(bridge, kind="table-clipboard", rows=rows)
    # An independent TSV reader and the editor must recover the same rectangle.
    text = io.StringIO(result["text"], newline="")
    assert list(csv.reader(text, delimiter="\t", strict=True)) == rows
    assert result["parsed"] == rows


@cases
@example(key="a/b~0", value="🧪", across=True, placement="before")
@example(key="__proto__", value="東京", across=False, placement="after")
@given(key=fields, value=fields, across=st.booleans(), placement=st.sampled_from(["inside", "before", "after"]))
def check_move(bridge, key, value, across, placement):
    records = [{key: [{"id": 0, "text": value}, 1, 2]}, {key: [3, 4, 5]}]
    row = int(across)
    # The UI drops relative to an original sibling. JSON Patch addresses the array after removal.
    index = {"inside": 3, "before": 2, "after": 3}[placement] - int(not across)
    original = [0, key, 0]
    destination = [row, key, index]
    anchor = [row, key] if placement == "inside" else [row, key, 2]
    expected = apply_patch(records, [{"op": "move", "from": JsonPointer.from_parts(original).path,
                                      "path": JsonPointer.from_parts(destination).path}])
    for mode in ("json", "lines"):
        def ref(path, mode=mode):
            return {"path": path} if mode == "json" else {"row": path[0], "path": path[1:]}

        source = canonical(records) if mode == "json" else "".join(canonical(item) + "\r\n" for item in records)
        move = {"from": ref(original), "target": ref(anchor), "placement": placement}
        result = call(bridge, kind="move", source=source, format=mode, move=move)
        actual = json.loads(result["edited"]) if mode == "json" else [
            json.loads(line) for line in result["edited"].split("\n") if line]
        assert canonical(actual) == canonical(expected)
        assert result["selected"] == ref(destination)
        assert result["restored"] == source and result["replayed"] == result["edited"]
        assert result["change"] == result["redo"] == {"from": ref(original), "to": ref(destination)}
        assert result["undo"] == {"from": ref(destination), "to": ref(original)}


@cases
@example(parts=["~1", "a/b", 1, "0", " "])
@given(parts=st.lists(st.one_of(fields, st.integers(0, 3)), max_size=7))
def check_pointer(bridge, parts):
    data = "target"
    for segment in reversed(parts):
        data = {segment: data} if isinstance(segment, str) else [None] * segment + [data]
    pointer = JsonPointer.from_parts(parts).path
    result = call(bridge, kind="pointer", pointer=pointer, data=data, parts=parts)
    assert result["path"] == parts
    assert result["encoded"] == pointer
    assert resolve_pointer(data, result["encoded"]) == result["resolved"] == "target"

    # One RFC 6901 pointer can address an array index and an object key in different records.
    records = [{"items": [data]}, {"items": {"0": data}}, {"items": []}]
    field = "/items/0" + pointer
    source = canonical(records[0]) + "\r\n" + canonical(records[1]) + "\n" + canonical(records[2])
    batch = call(bridge, kind="pointer-batch", source=source, pointer=field)
    assert batch["paths"] == [[0, ["items", 0, *parts]], [1, ["items", "0", *parts]]]
    assert batch["before"] == batch["restored"] == source
    expected = [set_pointer(record, field, "revised", inplace=False) for record in records[:2]]
    assert [json.loads(line) for line in batch["edited"].split("\n")] == [*expected, records[2]]


@cases
@example(key="__proto__", label="014", serial=2**53 + 1)
@example(key="a/b~c", label="北", serial=-(10**29))
@given(key=fields, label=fields, serial=st.integers(-(10**30), 10**30))
def check_inference(bridge, key, label, serial):
    samples = [
        {"id": serial, "details": {key: [label, 0]}, "optional": True},
        {"id": serial + 1, "details": {key: [False, None]}},
    ]
    # Serialize each record independently so large integers survive the test bridge.
    schema = call(bridge, kind="infer", rows=[canonical(record) for record in samples])
    Draft202012Validator.check_schema(schema)
    reader = Draft202012Validator(schema)
    for record in samples:
        reader.validate(record)
    for invalid in [{"details": {key: []}}, {"id": 1.5, "details": {key: []}},
                    {"id": serial, "details": {}}, {"id": serial, "details": {key: label}}]:
        assert not reader.is_valid(invalid), (schema, invalid)


@cases
@example(key="x/y~", value="🧪", limit=1)
@given(key=fields, value=fields, limit=st.integers(0, 8))
def check_schema(bridge, key, value, limit):
    schema = {"type": "object", "required": [key], "additionalProperties": False,
              "properties": {key: {"type": "string", "maxLength": limit}}}
    reference = Draft202012Validator(schema)
    for data in [{key: value}, {key: ""}, {key: True}, {}]:
        assert call(bridge, kind="schema", schema=schema, data=data) == reference.is_valid(data)


def check_gfm_pipes(bridge):
    # Compare the rendered header and body to GitHub's parser. The final backslash
    # protects the pipe even when it follows another backslash.
    for count, mark in product(range(1, 7), ("", "`", "``")):
        cell = mark + "p" + "\\" * count + "|q" + mark
        source = f"| {cell} | Name |\n| --- | --- |\n| Item | {cell} |"
        table = ElementTree.fromstring(github_flavored_markdown_to_html(source))
        [header, body] = table.findall(".//tr")
        assert len(header) == len(body) == 2
        [first, last] = ["".join(node.itertext()) for node in (header[0], body[1])]
        assert first == last and "|" in first
        text = first.replace("\\", r"\textbackslash{}").replace("|", r"\textbar{}")
        expected = r"\texttt{" + text + "}" if mark else text
        latex = call(bridge, kind="markdown", source=source)["source"]
        assert expected + " & Name" in latex and "Item & " + expected in latex, (cell, expected, latex)
    print("cmarkgfm verified escaped pipes in 18 table headers and body rows.")
    headers = ("Sample", "| Sample |", "| Sample", "Sample |")
    rules = ("| --- |", "--- |", "| ---", ":---:", "---", "|---|---|")
    for header, rule in product(headers, rules):
        source = f"{header}\n{rule}\nValue"
        html = github_flavored_markdown_to_html(source)
        latex = call(bridge, kind="markdown", source=source)["source"]
        assert (r"\begin{tabular}" in latex) == html.startswith("<table>"), (source, html, latex)
    print("cmarkgfm compared 24 single-column delimiters and heading controls.")


def check_schema_drafts(bridge):
    # Only the declared dialect changes. Explicit pointers, literals and field names remain significant.
    one = {"name": "One"}
    samples = [
        ("#/const", {"const": "C"}, "A"),
        ("#/if + #/then", {"if": {"type": "number"}, "then": {"minimum": 2}}, 1),
        ("#/contains", {"contains": {"type": "integer"}}, ["a"]),
        ("#/propertyNames", {"propertyNames": {"maxLength": 2}}, one),
        ("#/dependentRequired", {"dependentRequired": {"name": ["id"]}}, one),
        ("#/dependentSchemas", {"dependentSchemas": {"name": {"required": ["id"]}}}, one),
        ("#/unevaluatedProperties", {"unevaluatedProperties": False}, one),
        ("#/unevaluatedItems", {"unevaluatedItems": False}, [1]),
        ("#/prefixItems", {"prefixItems": [{"type": "string"}]}, [1]),
        ("#/minContains", {"contains": {"type": "number"}, "minContains": 2}, [1]),
        ("#/maxContains", {"contains": {"type": "number"}, "maxContains": 0}, [1]),
        ("#/dependencies", {"dependencies": {"name": ["id"]}}, one),
        ("#/definitions/list/prefixItems",
         {"definitions": {"list": {"prefixItems": [{"type": "string"}]}}, "$ref": "#/definitions/list"}, [1]),
        ("sibling", {"$ref": "#/definitions/id", "definitions": {"id": {"type": "integer"}}, "minimum": 3}, 1),
        ("field", {"properties": {"prefixItems": {"type": "string"}}}, {"prefixItems": 1}),
        ("dependency pointer", {"dependencies": {"prefixItems": ["id"]},
                                "definitions": {"unused": {"$ref": "#/dependencies"}}}, {"prefixItems": 1}),
        ("data", {"enum": [{"dependentRequired": 1}]}, {"dependentRequired": 2}),
        ("pointer", {"labels": {"prefixItems": {"type": "number"}}, "$ref": "#/labels/prefixItems"}, "text"),
    ]
    differences = []
    readers = (Draft4Validator, Draft7Validator, Draft201909Validator, Draft202012Validator)
    for reader in readers:
        uri = reader.META_SCHEMA.get("$id", reader.META_SCHEMA.get("id"))
        for label, rule, data in samples:
            schema = {"$schema": uri, **rule}
            reader.check_schema(schema)
            expected = reader(schema).is_valid(data)
            if call(bridge, kind="schema", schema=schema, data=data) != expected:
                differences.append((reader.__name__, label, expected))
    assert not differences, differences
    print(f"Compared {len(readers) * len(samples)} validation results across four JSON Schema drafts.")


# Restrict the generated inputs to exact results well within the workbook digit limit.
operands = st.one_of(st.sampled_from(["-0", "1.005", "1e-100", "1e+100", ".005", "9007199254740993"]),
                     st.decimals(min_value="-1e25", max_value="1e25", places=14).map(str))


@cases
@example(left="-1.005", right="0", percent=False, places=2)
@given(left=operands, right=operands, percent=st.booleans(), places=st.integers(0, 12))
def check_calculations(bridge, left, right, percent, places):
    display = {"kind": "percent" if percent else "number", "places": places}
    results = call(bridge, kind="calculations", data={"left": left, "right": right, "display": display})
    a, b = Fraction(left), Fraction(right)
    expected = {"add": a + b, "subtract": a - b, "multiply": a * b, "sum": a + b,
                "mean": (a + b) / 2, "min": min(a, b), "max": max(a, b)}
    if b:
        expected["divide"] = a / b
    else:
        assert results.pop("divide") == ["zero-denominator"]
    assert results.keys() == expected.keys()
    with localcontext() as ctx:
        ctx.prec = 512
        for op, value in expected.items():
            result = results[op]
            assert result["fraction"] == [str(value.numerator), str(value.denominator)], (op, result)
            assert Fraction(result["exact"]) == value, (op, result)
            scaled = value * (100 if percent else 1)
            decimal = Decimal(scaled.numerator) / Decimal(scaled.denominator)
            rounded = decimal.quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
            text = format(rounded if rounded else abs(rounded), "f") + ("%" if percent else "")
            assert result["display"] == text and result["replay"] == "matched", (op, text, result)


def author_labels(source):
    def label(person):
        words = person.first_names + person.middle_names + person.prelast_names + person.last_names + person.lineage_names
        return " ".join(words).removeprefix("{").removesuffix("}")

    entries = parse_string(source, "bibtex").entries
    return [", ".join(label(person) for person in entry.persons["author"]) for entry in entries.values()]


def check_bibliography(bridge):
    names = ["van der Meer, Anna and de la Cruz, Jr., Luis", "{Bird and Tree Group}",
             "de la Vallée Martin, Ana Luisa", "Reed, III, Lee", "Carter, Iris"]
    native = "\n".join(f"@book{{ref{i}, title={{Survey}}, author={{{name}}}}}" for i, name in enumerate(names))
    # Exercise a different writer's quoted field style as well as braced literals.
    variants = product(["Ana", "Anna Louise", "Émile"], ["", "de la", "van der", "von"], ["", "Jr.", "III"])
    for index, (first_name, particle, suffix) in enumerate(variants):
        author = Person(first=first_name, prelast=particle, last="Meer", lineage=suffix)
        entry = Entry("book", fields={"title": "Rain"}, persons={"author": [author]})
        native += "\n" + BibliographyData({f"study{index}": entry}).to_string("bibtex").strip()
    csl = json.dumps([{"type": "book", "id": "group", "title": "Rain", "author": [
        {"given": "Luis", "non-dropping-particle": "de la", "family": "Cruz", "suffix": "Jr."},
        {"given": "Anna", "dropping-particle": "van der", "family": "Meer"},
        {"literal": "Bird and Tree Group"},
    ]}])
    for ext, source in [("bib", native), ("json", csl)]:
        result = call(bridge, kind="bibliography", source=source, format=ext)
        if ext == "bib":
            assert result["bib"] == native
        expected = author_labels(result["bib"])
        assert result["preview"] == expected, (ext, result["preview"], expected)
        assert result["reopened"] == expected, (ext, result["reopened"], expected)
    print("Checked BibTeX and CSL author previews and reopened libraries against Pybtex.")


def check_ris(bridge):
    source = "\r\n".join([
        "TY  - JOUR", "ID  - atlas", "TI  - Bird atlas", "AU  - Gale, Alex", "AU  - Wu, Jane",
        "N1  - Collected in June", "UR  - https://example.org/article", "KW  - Birds",
        "N1  - Reviewed in July", "UR  - https://example.org/data", "KW  - Fieldwork", "ER  -",
        "TY  - BOOK", "ID  - guide", "TI  - Field guide", "AU  - Lee, Chris",
        "N1  - First edition", "UR  - https://example.org/guide", "KW  - Woodland", "ER  -", "",
    ])
    records = rispy.loads(source)
    result = call(bridge, kind="bibliography", format="ris", source=source)
    entries = parse_string(result["bib"], "bibtex").entries
    assert len(entries) == len(records) == 2
    for record in records:
        entry = entries[record["id"]]
        assert [str(person) for person in entry.persons["author"]] == record["authors"]
        assert entry.fields["keywords"].split(",") == record["keywords"]
        assert entry.fields["url"] == record["urls"][0]
        assert entry.fields["note"] == "; ".join(record["notes"] + record["urls"][1:])
    print("Checked repeated RIS fields and saved BibTeX with rispy and Pybtex.")


def check_ris_numbers(bridge):
    numbers = ["978-0-306-40615-7", "0-306-40615-2", "0-8044-2957-X", "2049-3630", "2434-561X"]
    groups = [[number] for number in numbers] + [numbers[:2], numbers[-2:], numbers, numbers[::-1]]
    lines = []
    for index, (kind, group) in enumerate(product(["CPAPER", "CONF", "BOOK", "CHAP", "JOUR"], groups)):
        lines.extend(["TY  - " + kind, f"ID  - coast{index}", "TI  - Coast", "TI  - Coast"])
        lines.extend("SN  - " + value for value in group)
        lines.extend(["ER  -", ""])
    source = "\n".join(lines)
    records = rispy.loads(source, mapping={"TY": "type", "ID": "id", "TI": "title", "SN": "numbers"}, list_tags=["SN"])
    result = call(bridge, kind="bibliography", format="ris", source=source)
    entries = parse_string(result["bib"], "bibtex").entries
    assert len(entries) == len(records) == 45
    for record in records:
        saved = entries[record["id"]].fields
        assert saved["title"] == "{" + record["title"] + "}"
        values = record["numbers"]
        assert all(isbn.is_valid(value) != issn.is_valid(value) for value in values)
        for name, reader in (("isbn", isbn), ("issn", issn)):
            expected = "; ".join(value for value in values if reader.is_valid(value))
            assert saved.get(name, "") == expected, (record, name, expected, saved)
    print("python-stdnum and Pybtex verified ISBN and ISSN fields in 45 RIS records with repeated titles.")


def check_publication_years(bridge):
    # One full Gregorian cycle includes the century exceptions and 97 leap days.
    source = "".join(
        f"TY  - JOUR\nID  - coast{year}\nTI  - Survey\nY1  - {year}/02/29/\nY2  - 2025/06/03/\nER  - \n"
        for year in range(1800, 2200)
    )
    records = rispy.loads(source)
    result = call(bridge, kind="bibliography", format="ris", source=source)
    entries = parse_string(result["bib"], "bibtex").entries
    assert len(entries) == len(records) == 400
    for record in records:
        fields = entries[record["id"]].fields
        year = record["publication_year"].split("/")[0]
        assert fields["year"] == year, (record["id"], fields)
        expected = f"{year}-02-29" if isleap(int(year)) else None
        assert fields.get("date") == expected, (record["id"], fields)
    print("Checked 400 RIS publication years against rispy, Pybtex and the Gregorian calendar.")


def check_language_aliases(bridge):
    # CLDR supplies the current language subtag. Keep the regional part of the request.
    aliases = get_global("language_aliases")
    for legacy, region, model in [("iw", "IL", "heb"), ("in", "ID", "ind"), ("tl", "PH", "fil")]:
        canonical = aliases[legacy] + "-" + region
        expected = call(bridge, kind="languageAlias", locale=canonical)
        assert expected["tag"].split("-")[0] == aliases[legacy]
        assert expected["model"] == model
        for request in (legacy, legacy + "-" + region, legacy.upper() + "-" + region.lower()):
            actual = call(bridge, kind="languageAlias", locale=request)
            assert actual == expected, (request, actual, expected)
            assert actual["browser"] == actual["request"] == actual["explicit"] == actual["tag"]
            assert actual["excluded"] == "de"
    print("Checked nine CLDR language aliases and variants in browser preferences, requests and OCR.")


def check_locales(bridge):
    locales = call(bridge, kind="locales")
    assert len({item["tag"] for item in locales}) == len(locales) >= 30
    cldr = call(bridge, kind="cldrVersion")
    counts = [0, 1, 2, 3, 4, 5, 6, 10, 11, 12, 19, 20, 21, 22, 24, 25, 100, 101, 102, 111, 1234]
    pairs = [[n, counts[(i + 1) % len(counts)]] for i, n in enumerate(counts)]
    for item in locales:
        locale = Locale.parse(item["tag"], sep="-")
        assert locale.character_order == {"ltr": "left-to-right", "rtl": "right-to-left"}[item["dir"]], item
        forms = call(bridge, kind="tableForms", locale=item["tag"], data=pairs)
        assert len(forms) == len(pairs)
        # CLDR 49 added a Vietnamese "one" category for 0 and 1. Node with
        # CLDR 48 uses only "other" (unicode-org/cldr, supplemental/plurals.xml).
        rule = locale.plural_form
        if item["tag"] == "vi" and cldr < 49:
            rule = Locale.parse("root").plural_form
        for (rows, columns), actual in zip(pairs, forms):
            expected = f"{rule(rows)} × {rule(columns)}"
            assert actual == expected, (item["tag"], rows, columns, expected, actual)
        # Use the CLDR sign symbol directly. Babel's default decimal pattern uses ASCII "-".
        minus = numbers.get_minus_sign_symbol(locale, numbering_system="default")
        dot = numbers.get_decimal_symbol(locale, numbering_system="default")
        for digits in ["0123456789", "٠١٢٣٤٥٦٧٨٩", "۰۱۲۳۴۵۶۷۸۹", "০১২৩৪৫৬৭৮৯"]:
            for token in ["0.25", "-0.00", "-9007199254740993123.50"]:
                source = token.translate(str.maketrans("0123456789", digits)).replace(".", dot).replace("-", minus)
                actual = call(bridge, kind="decimal", source=source, locale=item["tag"])
                assert actual == token, (item["tag"], ascii(source), ascii(actual), token)
    print(f"Checked {len(pairs) * len(locales)} independent row and column plural forms against Babel CLDR.")
    print(f"Checked CLDR direction, decimal and negative signs in {len(locales)} locales across four digit sets.")


def main():
    with tempfile.TemporaryDirectory() as work:
        set_hypothesis_home_dir(Path(work))
        with subprocess.Popen(
            ["node", Path(__file__).with_name("bridge.mjs")],
            cwd=work, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8",
        ) as bridge:
            try:
                call(bridge, kind="yaml", source="x: 1\nx: 2", format="yaml", issue="yaml-key")
                call(bridge, kind="yaml", source='{"x":', format="json", issue="json-syntax")
                call(bridge, kind="pointer", pointer="/~9", data={}, parts=[], issue="path-pointer")
                print("Rejected duplicate YAML keys, incomplete JSON and an invalid JSON Pointer escape.")
                check_bibliography(bridge)
                check_ris(bridge)
                check_ris_numbers(bridge)
                check_publication_years(bridge)
                check_language_aliases(bridge)
                check_locales(bridge)
                check_schema_drafts(bridge)
                check_gfm_pipes(bridge)
                for check in [check_yaml, check_csv, check_table_clipboard, check_pointer, check_move,
                              check_schema, check_inference, check_calculations]:
                    check(bridge)
                    print(f"{check.__name__} passed ({cases.max_examples} generated cases plus explicit examples).", flush=True)
            finally:
                bridge.stdin.close()
                bridge.wait(timeout=10)
            if bridge.returncode:
                raise SystemExit(bridge.returncode)


if __name__ == "__main__":
    main()
