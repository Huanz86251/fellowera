"""Compare editable DOT imports to native Graphviz SVG without relying on layout metrics."""

import json
from pathlib import Path
import subprocess
from xml.etree import ElementTree


def paint(shape, key):
    color = shape.attrib.get(key, "none").lower()
    if key == "stroke" and float(shape.attrib.get("stroke-width", "1")) == 0:
        return "none"
    if color == "transparent" or float(shape.attrib.get(f"{key}-opacity", "1")) == 0:
        return "none"
    return color


def edge_ink(group, separate):
    shapes = [item for item in group.iter() if item.tag.endswith(("}path", "}polygon", "}polyline", "}ellipse"))]
    labels = sorted(item.text for item in group.findall(".//{*}text") if item.text)
    painted = any(paint(item, key) != "none" for item in shapes for key in ("fill", "stroke"))
    dashed = any(paint(item, "stroke") != "none" and "stroke-dasharray" in item.attrib for item in shapes)
    if not separate:
        return painted or bool(labels), labels, dashed
    # The route is dashed and each terminal marker is a separate solid shape.
    # Check both so a label or filled arrowhead cannot mask an extra black line.
    routes = []
    markers = []
    for item in shapes:
        color = paint(item, "stroke")
        if color == "none":
            color = paint(item, "fill")
        # The editor may put a white label background over a visible route.
        if dashed and labels and color == "#ffffff" and paint(item, "stroke") == "none":
            continue
        if color != "none":
            layer = routes if "stroke-dasharray" in item.attrib else markers
            layer.append({"black": "#000000"}.get(color, color))
    return painted or bool(labels), labels, sorted(routes), sorted(markers)


def main():
    samples = subprocess.check_output(["node", Path(__file__).with_suffix(".mjs")], timeout=30)
    edges = 0
    mismatches = []
    for sample in json.loads(samples):
        source = sample["source"]
        native = subprocess.check_output(["dot", "-Tsvg"], input=source.encode(), timeout=10)
        if "edges" in sample:
            edges += 1
            [group] = ElementTree.fromstring(native).findall(".//{*}g[@class='edge']")
            expected = edge_ink(group, sample["separate"])
            actual = edge_ink(ElementTree.fromstring(sample["exported"]), sample["separate"])
            if actual != expected or sample["edges"] != int(expected[0]):
                mismatches.append(f"{source}: expected {expected}, got {actual} with {sample['edges']} edges")
            continue
        # Skip Graphviz's page background and inspect the one node in each sample.
        group = ElementTree.fromstring(native).find(".//{*}g[@class='node']")
        [original] = [item for item in group if item.tag.endswith(("}polygon", "}path", "}ellipse", "}rect"))]
        [saved] = ElementTree.fromstring(sample["exported"]).findall(".//{*}path")
        for key in ("fill", "stroke"):
            expected, actual = paint(original, key), paint(saved, key)
            if expected != actual:
                raise ValueError(f"{source}: expected {key} {expected}, got {actual}")
    if mismatches:
        raise ValueError("\n".join(mismatches))
    print(f"Native Graphviz matched editable fills, outlines and {edges} edge visibility cases.")


if __name__ == "__main__":
    main()
