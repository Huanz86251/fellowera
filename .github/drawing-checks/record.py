"""Check rounded DOT records against native field layouts and port endpoints."""

import json
from pathlib import Path
import subprocess


def native(command, source):
    return subprocess.check_output(command, input=source, text=True, timeout=10)


def reference(source):
    # gvpr reads the actual named ports, including compass suffixes. Convert only
    # the frame shape for native dot, which omits rects on Mrecord nodes.
    ports = 'E{printf("%s %s %s %s %s\\n",label,$.tail.name,tailport,$.head.name,headport)}'
    links = {}
    for line in native(["gvpr", ports], source).splitlines():
        label, start, tail, end, head = line.split(" ")
        links[label] = [port.split(":")[0] or node for node, port in [(start, tail), (end, head)]]
    plain = native(["gvpr", "-c", 'N[shape=="Mrecord"]{shape="record"}'], source)
    graph = json.loads(native(["dot", "-Tjson"], plain))
    record = next(item for item in graph["objects"] if item["name"] == "sheet")
    boxes = [list(map(float, row.split(","))) for row in record["rects"].split()]
    labels = [item["text"] for item in record["_ldraw_"] if item["op"] == "T"]
    assert len(labels) == len(boxes) == 4 and len(links) == 3
    relations = []
    for i, box in enumerate(boxes):
        for j, other in enumerate(boxes):
            if box[2] <= other[0]:
                relations.append([i, j, "left"])
            if box[1] >= other[3]:
                relations.append([i, j, "above"])
    return dict(source=source, labels=labels, links=links, relations=relations)


def main():
    samples = []
    for direction in ("TB", "BT", "LR", "RL"):
        for layout in ("a|b|c|d", "{a|{b|c}|d}", "{a|b}|{c|d}", "a|{b|{c|d}}"):
            fields = "".join(f"<{ch}>{ch}" if ch.isalpha() else ch for ch in layout)
            source = f"""digraph {{
                rankdir={direction}
                sheet [shape=Mrecord, label="{fields}"]
                inbox -> sheet:d [label=enter]
                sheet:b -> outbox [label=leave]
                sheet:c:e -> sheet:a:w [label=again]
            }}"""
            samples.append(reference(source))
    subprocess.run(["node", Path(__file__).with_suffix(".mjs")], input=json.dumps(samples),
                   text=True, check=True, timeout=30)
    print(f"gvpr and dot verified {len(samples)} rounded record layouts and {len(samples) * 3} saved connections.")


if __name__ == "__main__":
    main()
