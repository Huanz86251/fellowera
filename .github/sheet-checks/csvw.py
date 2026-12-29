"""Read the approved W3C CSVW test036 file and export selected columns in both orders."""

import base64
import csv
from hashlib import sha256
import io
import json
from pathlib import Path
import sys

source = Path(sys.argv[1]).read_bytes()
if sha256(source).hexdigest() != "85e581812cf9e48b5d6f96e1a3147ea6200602a476f2fecb8f2d0dd650895c13":
    raise ValueError("Unexpected CSVW test036 input")


def emit(name, data, rows, separator=","):
    parsed = list(csv.reader(io.StringIO(data.decode("utf-8"), newline=""), delimiter=separator, strict=True))
    assert parsed == rows
    print(json.dumps({"name": name, "bytes": base64.b64encode(data).decode("ascii"),
                      "extension": "csv", "locale": "en", "rows": rows}))


table = list(csv.reader(io.StringIO(source.decode("utf-8"), newline=""), strict=True))
assert len(table) == 4 and all(len(row) == 9 for row in table)
emit("CSVW test036", source, table)

# The last inspection has seven semicolons in Comments and a comma in KML.
# A user may copy only this record, without a header to reveal the dialect.
for fields in [("Comments", "KML"), ("KML", "Comments"), ("KML", "GID", "Comments")]:
    indexes = [table[0].index(field) for field in fields]
    projection = [[row[i] for i in indexes] for row in table]
    for indexes_to_copy in [[3], [0, 3], [3, 1]]:
        subset = [projection[i] for i in indexes_to_copy]
        for delimiter in ",;":
            for quoting in [csv.QUOTE_MINIMAL, csv.QUOTE_ALL]:
                output = io.StringIO(newline="")
                csv.writer(output, delimiter=delimiter, quoting=quoting).writerows(subset)
                label = f"CSVW {fields} rows {indexes_to_copy} {delimiter!r} quoting={quoting}"
                emit(label, output.getvalue().encode("utf-8"), subset, delimiter)
