"""Generate spreadsheet interchange cases from the data files in csv-spectrum."""

import base64
import csv
import io
import json
from pathlib import Path
import sys
import tarfile


def emit(name, data, rows, locale="en", extension="csv"):
    print(json.dumps({"name": name, "bytes": base64.b64encode(data).decode("ascii"),
                      "rows": rows, "locale": locale, "extension": extension}))


def encode(rows, separator, codec):
    output = io.StringIO(newline="")
    csv.writer(output, delimiter=separator).writerows(rows)
    bom = "\ufeff" if codec.startswith("utf-16") else ""
    return (bom + output.getvalue()).encode(codec)


samples = [
    ("utf-8", "en", "a\u2028b\u2029c\u0085d\ufeff\n🇯🇵"),
    ("utf-16le", "en", "🏔\u2028☃\r雪"),
    ("utf-16be", "en", "ℤ\r\n日\t本"),
    ("cp1252", "en", "Dépôt — €"),
    ("cp932", "ja", "港区東京飛行場"),
    ("cp1251", "ru", "Иванов"),
    ("gb18030", "zh-CN", "地铁站"),
    ("big5", "zh-TW", "倉庫"),
]

# Read the pinned archive in memory. Never install or run its JavaScript.
with tarfile.open(sys.argv[1], "r:gz") as archive:
    for path in sorted(archive.getnames()):
        if not path.startswith("package/csvs/") or not path.endswith(".csv"):
            continue
        name = Path(path).stem
        if name == "location_coordinates":
            continue  # Malformed quotes and conflicting values in the upstream pair.
        records = json.load(archive.extractfile(f"package/json/{name}.json"))
        keys = list(records[0])
        rows = [keys, *[[record[key] for key in keys] for record in records]]
        emit(name, archive.extractfile(path).read(), rows)
        for codec, locale, sample in samples:
            trial = [[*row, sample if index else "Site"] for index, row in enumerate(rows)]
            for separator in ",;\t":
                try:
                    data = encode(trial, separator, codec)
                except UnicodeEncodeError:
                    continue  # Some original text cannot be encoded in this code page.
                emit(f"{name} {codec} {separator!r}", data, trial, locale, "tsv" if separator == "\t" else "csv")

# A literal first row can look like a separator directive once quotes are removed.
for separator in ",;\t":
    rows = [["SeP=", ""], ["one", "two"], ["three", "four"]]
    header = f'"SeP="{separator}\r\n'.encode("ascii")
    emit(f"literal header {separator!r}", header + encode(rows[1:], separator, "utf-8"), rows)

# More punctuation in the heading than actual delimiters. A quoted note
# spanning two physical lines still forms a single logical record.
for separator, punctuation in [(",", ";"), (";", ","), ("\t", ",")]:
    for column in [0, 1]:
        record = ["17", "42"]
        record[column] = f"North{punctuation} East\r\nSouth{punctuation} West"
        rows = [[f"Category{punctuation} office{punctuation} city", "Note"], record]
        # The writer knows the dialect. Python's Sniffer can disagree on
        # short, multiline records across versions. Only the app must infer it.
        for codec in ("utf-8", "utf-16le", "utf-16be"):
            data = encode(rows, separator, codec)
            sample = data.decode(codec).removeprefix("\ufeff")
            assert list(csv.reader(io.StringIO(sample, newline=""), delimiter=separator, strict=True)) == rows
            emit(f"multiline {separator!r} {column} {codec}", data, rows)
