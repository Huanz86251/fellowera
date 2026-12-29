"""Read one or more adjacent JSON documents per YAML Test Suite example."""

import json
from pathlib import Path
import sys

root = Path(sys.argv[1])
decoder = json.JSONDecoder()
examples = {}
# Only case IDs and numbered subcases are needed. The name and tags folders
# are alternative indexes and can contain symlinks to the same test data.
for source in sorted(root.glob("[A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9]/**/in.yaml")):
    folder = source.parent
    documents = []
    reference = folder / "in.json"
    if reference.exists():
        text = reference.read_text(encoding="utf-8").strip()
        while text:
            value, end = decoder.raw_decode(text)
            documents.append(value)
            text = text[end:].strip()
    examples[folder.relative_to(root).as_posix()] = {
        "yaml": source.read_bytes().decode("utf-8"),
        "error": (folder / "error").exists(),
        "expected": documents if reference.exists() else None,
    }

json.dump(examples, sys.stdout, allow_nan=False)
