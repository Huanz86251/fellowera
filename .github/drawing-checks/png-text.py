"""Write synthetic diagrams with Pillow and read the pixels and embedded text independently."""

from base64 import b64decode
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import quote, unquote
from xml.etree.ElementTree import fromstring

import gi
from PIL import Image, PngImagePlugin

gi.require_version("GdkPixbuf", "2.0")
from gi.repository import GdkPixbuf


def diagram(folder, kind, label, compressed):
    name = f"{kind}-{int(compressed)}.png"
    path = folder / name
    xml = (
        '<mxfile><diagram name="Notes"><mxGraphModel><root>'
        '<mxCell id="0"/><mxCell id="1" parent="0"/>'
        f'<mxCell id="2" vertex="1" parent="1" value="{label}">'
        '<mxGeometry x="20" y="30" width="190" height="70" as="geometry"/>'
        '</mxCell></root></mxGraphModel></diagram></mxfile>'
    )
    info = PngImagePlugin.PngInfo()
    if kind == "international":
        info.add_itxt("mxfile", xml, lang="ja", tkey="編集", zip=compressed)
    else:
        key = "Description" if kind == "ordinary" else "mxfile"
        info.add_text(key, quote(xml, safe="") if kind == "encoded" else xml, zip=compressed)
    expected_chunk = b"iTXt" if kind == "international" else b"zTXt" if compressed else b"tEXt"
    assert [tag for tag, *_ in info.chunks] == [expected_chunk]
    Image.new("RGB", (8, 6), "#228833").save(path, pnginfo=info)
    return {"name": name, "label": None if kind == "ordinary" else label}


def scene(folder, compressed):
    name = f"scene-{int(compressed)}.png"
    key = "application/vnd.excalidraw+json"
    label = "Map · Köln 東京"
    element = {
        "id": "title", "type": "text", "x": 20, "y": 30, "width": 190, "height": 35,
        "text": label, "fontSize": 20, "angle": 0, "strokeColor": "#284758",
    }
    data = {"type": "excalidraw", "version": 2, "elements": [element], "files": {}}
    info = PngImagePlugin.PngInfo()
    info.add_itxt(key, json.dumps(data, ensure_ascii=False), zip=compressed)
    path = folder / name
    Image.new("RGB", (8, 6), "#228833").save(path, pnginfo=info)
    return {"name": name, "label": label, "scene": True}


def check_inputs(folder, cases):
    files = [folder / case["name"] for case in cases]
    rows = subprocess.run(
        ["java", "-Xmx96m", "-Djava.awt.headless=true", Path(__file__).with_name("ReadPngText.java"), *files],
        stdout=subprocess.PIPE, text=True, check=True, timeout=30,
    ).stdout.splitlines()
    options = 0
    for path, case, row in zip(files, cases, rows, strict=True):
        decoded = GdkPixbuf.Pixbuf.new_from_file(str(path))
        assert (decoded.get_width(), decoded.get_height()) == (8, 6)
        color = bytes.fromhex("228833") + (b"\xff" if decoded.get_has_alpha() else b"")
        pixels, stride = decoded.get_pixels(), decoded.get_rowstride()
        for y in range(6):
            assert pixels[y * stride:y * stride + 8 * len(color)] == color * 8, path.name
        source = None if row == "-" else b64decode(row, validate=True).decode("utf-8")
        # Some GdkPixbuf 2.44 loaders only return pixels. ImageIO must recover
        # every embedded drawing, even on systems without text options.
        key = "application/vnd.excalidraw+json" if case.get("scene") else "mxfile"
        option = decoded.get_option("tEXt::" + key)
        if option is not None:
            assert option == source, path.name
            options += 1
        if case["label"] is None:
            assert source is None, path.name
            continue
        assert source, path.name
        if case.get("scene"):
            assert json.loads(source)["elements"][0]["text"] == case["label"], path.name
        else:
            xml = unquote(source) if source.startswith("%") else source
            node = fromstring(xml).find(".//mxCell[@vertex]")
            assert node is not None and node.get("value") == case["label"], path.name
    print(f"ImageIO checked every text field. GdkPixbuf verified all pixels and returned {options} drawing options.")


if __name__ == "__main__":
    examples = {
        "ascii": "Loss 5% (station %20)",
        "latin1": "Café Noël à Malmö",
        "international": "Café 東京 · Δ",
        "encoded": "Café 東京 · Δ",
        "ordinary": "Description only",
    }
    with TemporaryDirectory() as directory:
        cases = [
            diagram(Path(directory), kind, label, compressed)
            for kind, label in examples.items()
            for compressed in (False, True)
        ]
        cases.extend(scene(Path(directory), compressed) for compressed in (False, True))
        check_inputs(Path(directory), cases)
        subprocess.run(
            ["node", Path(__file__).with_suffix(".mjs"), directory],
            input=json.dumps(cases), text=True, timeout=30, check=True,
        )
