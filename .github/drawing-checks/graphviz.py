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


def main():
    samples = subprocess.check_output(["node", Path(__file__).with_suffix(".mjs")], timeout=30)
    for sample in json.loads(samples):
        source = sample["source"]
        native = subprocess.check_output(["dot", "-Tsvg"], input=source.encode(), timeout=10)
        # Skip Graphviz's page background and inspect the one node in each sample.
        group = ElementTree.fromstring(native).find(".//{*}g[@class='node']")
        [original] = [item for item in group if item.tag.endswith(("}polygon", "}path", "}ellipse", "}rect"))]
        [saved] = ElementTree.fromstring(sample["exported"]).findall(".//{*}path")
        for key in ("fill", "stroke"):
            expected, actual = paint(original, key), paint(saved, key)
            if expected != actual:
                raise ValueError(f"{source}: expected {key} {expected}, got {actual}")
    print("Native Graphviz matched editable fills and outlines.")


if __name__ == "__main__":
    main()
