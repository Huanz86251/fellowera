"""Render inserted contents with PDFium and compare to the same layout in an uncropped document."""

from base64 import b64decode
import json
from pathlib import Path
import subprocess

import pypdfium2 as pdfium


def render(data):
    pages = []
    with pdfium.PdfDocument(b64decode(data, validate=True)) as pdf:
        for page in pdf:
            text = page.get_textpage().get_text_bounded()
            pixels = page.render(scale=1).to_pil().tobytes()
            pages.append((page.get_size(), page.get_rotation(), text, pixels))
    return pages


samples = json.loads(subprocess.check_output(["node", Path(__file__).with_suffix(".mjs")], timeout=45))
source = render(samples["source"])
result = render(samples["result"])
control = render(samples["control"])
count = len(result) - len(source)
assert count == len(control) - len(source) > 1
assert result[:1] + result[1 + count:] == source
for i in range(1, count + 1):
    size, rotation, text, pixels = result[i]
    assert size == (612, 792) and rotation == 0, (i, size, rotation)
    assert "Maintenance contents" in text and f"Contents {i} / {count}" in text
    assert pixels == control[i][3], f"Unexpected marks on contents page {i}"

rotated = render(samples["Rotate"])[1]
cropped = render(samples["CropBox"])[1]
assert rotated[:2] == ((792, 612), 90)
assert cropped[:2] == ((450, 520), 0) and "Maintenance contents" not in cropped[2]
print(f"PDFium matched {count} contents sheets and detected both inherited geometry errors.")
