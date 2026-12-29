"""Write synthetic diagrams with Pillow and read their labels independently with GdkPixbuf."""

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
    decoded = GdkPixbuf.Pixbuf.new_from_file(str(path))
    assert (decoded.get_width(), decoded.get_height()) == (8, 6)
    source = decoded.get_option("tEXt::mxfile")
    if kind == "ordinary":
        assert source is None
        return {"name": name, "label": None}
    node = fromstring(unquote(source) if kind == "encoded" else source).find(".//mxCell[@vertex]")
    assert node is not None and node.get("value") == label, name
    return {"name": name, "label": node.get("value")}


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
    source = GdkPixbuf.Pixbuf.new_from_file(str(path)).get_option("tEXt::" + key)
    assert json.loads(source)["elements"][0]["text"] == label
    return {"name": name, "label": label, "scene": True}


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
        subprocess.run(
            ["node", Path(__file__).with_suffix(".mjs"), directory],
            input=json.dumps(cases), text=True, timeout=30, check=True,
        )
