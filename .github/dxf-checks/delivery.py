"""Use GDAL's DXF reader to check opacity independently of editing and saving."""

import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

import ezdxf


def fixture(path):
    doc = ezdxf.new("R2010", units=4)
    doc.layers.add("Front", color=1)
    doc.layers.add("Archive", color=3).off()
    model = doc.modelspace()
    block = doc.blocks.new("Plate")
    block.add_line((0, 0), (25, 5))
    block.add_text("BLOCK", dxfattribs={"insert": (0, 15), "height": 5})
    for n, name in enumerate(("PASS", "DRAFT", "ON", "OLD")):
        x = n * 60
        props = {"layer": "Archive" if name == "OLD" else "Front", "invisible": int(name == "DRAFT")}
        model.add_line((x, 0), (x + 25, 5), dxfattribs=props)
        model.add_text(name, dxfattribs={**props, "insert": (x, 10), "height": 5})
        model.add_mtext("MEMO " + name, dxfattribs={**props, "insert": (x, 14), "char_height": 5})
        model.add_lwpolyline([(x, -6), (x + 15, -6), (x + 15, -4)], close=True, dxfattribs=props)
    model.add_blockref("Plate", (240, 0), dxfattribs={"layer": "Front", "invisible": 1})
    ref = model.add_blockref("Plate", (300, 0), dxfattribs={"layer": "Front"})
    for flag in (0, 1):
        tag = "ATTR" + str(flag)
        ref.add_attrib(tag, tag, (300, 22 + 5 * flag), dxfattribs={"layer": "Front", "flags": flag, "height": 5})
    doc.saveas(path)
    return doc


def visible(path):
    # OGR expresses disabled entities and switched-off layers with zero alpha.
    data = subprocess.check_output([
        "ogr2ogr", "--config", "DXF_MERGE_BLOCK_GEOMETRIES", "FALSE", "-f", "GeoJSON",
        "-dialect", "OGRSQL", "-sql", "SELECT OGR_STYLE AS style, Text FROM entities",
        "/vsistdout/", path,
    ], timeout=10)
    features = json.loads(data)["features"]
    labels, lines = [], []
    for feature in features:
        props, geom = feature["properties"], feature["geometry"]
        ink = re.search(r"c:#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?[,)]", props["style"])
        assert ink, props
        if ink[1] == "00":
            continue
        if geom["type"] == "Point":
            labels.append(props["Text"])
        else:
            assert geom["type"] == "LineString"
            lines.append(tuple(tuple(round(v, 1) for v in point[:2]) for point in geom["coordinates"]))
    return sorted(labels), sorted(lines)


def check(folder):
    source = folder / "source.dxf"
    doc = fixture(source)
    expected = visible(source)
    labels, lines = expected
    assert labels == ["ATTR0", "BLOCK", "MEMO ON", "MEMO PASS", "ON", "PASS"] and len(lines) == 5, expected
    # Mutate actual entity flags in two independent controls.
    draft = next(item for item in doc.modelspace().query("TEXT") if item.dxf.text == "DRAFT")
    draft.dxf.invisible = 0
    changed = folder / "changed.dxf"
    doc.saveas(changed)
    assert visible(changed) == (sorted([*labels, "DRAFT"]), lines)
    draft.dxf.invisible = 1
    doc.modelspace().query("INSERT")[-1].attribs[1].dxf.flags = 0
    doc.saveas(changed)
    assert visible(changed) == (sorted([*labels, "ATTR1"]), lines)
    # A moved endpoint must fail even when labels and path counts match.
    doc.modelspace().query("INSERT")[-1].attribs[1].dxf.flags = 1
    doc.modelspace().query("LINE").first.dxf.end = (26, 5)
    doc.saveas(changed)
    shifted_labels, shifted_lines = visible(changed)
    assert shifted_labels == labels and len(shifted_lines) == len(lines) and shifted_lines != lines
    subprocess.run(["node", Path(__file__).with_suffix(".mjs"), folder], check=True, timeout=20)
    for name in ("source", "r2000", "r2010"):
        actual = json.loads((folder / f"{name}.json").read_text())
        total = 11 if name == "r2010" else 22
        assert actual == {"visible": len(labels) + len(lines), "labels": labels, "total": total}, (name, actual)
        if name != "source":
            result = visible(folder / f"{name}.dxf")
            assert result == expected, (name, result)
    print("GDAL verified six visible DXF labels and five paths before and after two exports. Both flag controls and a 1 mm shift were detected.")


if __name__ == "__main__":
    with TemporaryDirectory() as work:
        check(Path(work))
