"""Exchange synthetic editable graphs with NetworkX and igraph."""

from collections import Counter
from io import BytesIO
import json
import math
from pathlib import Path
import subprocess
from tempfile import TemporaryFile
from xml.etree import ElementTree

import igraph
import networkx as nx
import pydot


def routes(kind):
    graph = kind()
    graph.add_node("gate", label="Gate <A & B>")
    graph.add_node("quay", label="東京\n港")
    graph.add_node("depot", label="المستودع")
    graph.add_node("island", label="Île 🏝️")
    graph.add_node("blank", label="")
    graph.add_edge("gate", "blank", label="")
    graph.add_edge("gate", "quay", label="Express →")
    graph.add_edge("quay", "depot", label="貨物 & <Air>")
    graph.add_edge("depot", "depot", label="Inspect")
    if graph.is_directed():
        graph.add_edge("depot", "quay", label="Retour")
    if graph.is_multigraph():
        graph.add_edge("gate", "quay", label="Local")
    return graph


def signature(graph):
    # Drawing IDs change on import. The distinct labels identify our endpoints.
    assert all("label" in node for _, node in graph.nodes(data=True)), "A node lost its label field"
    labels = {key: node["label"] for key, node in graph.nodes(data=True)}
    edges = Counter()
    for start, end, label in graph.edges(data="label"):
        a, b = labels[start], labels[end]
        if not graph.is_directed() and b < a:
            a, b = b, a
        edges[a, b, label] += 1
    return graph.is_directed(), graph.is_multigraph(), Counter(labels.values()), edges


def read_plain_graphml(document):
    # NetworkX also recognizes yFiles labels. igraph reads only the standard
    # attributes, so a drawing cannot pass on its visual extension alone.
    with TemporaryFile() as source:
        source.write(document)
        source.seek(0)
        return igraph.Graph.Read_GraphML(source).to_networkx()


def exchange(graph, *, named_keys=False):
    source = BytesIO()
    nx.write_graphml(graph, source, named_key_ids=named_keys)
    result = subprocess.check_output(
        ["node", Path(__file__).with_name("roundtrip.mjs")],
        input=source.getvalue(), timeout=30,
    )
    reopened = nx.read_graphml(BytesIO(result))
    expected, actual = signature(graph), signature(reopened)
    assert expected == actual, f"{type(graph).__name__}: expected {expected}, got {actual}"
    plain = signature(read_plain_graphml(result))
    assert expected == plain, f"igraph: expected {expected}, got {plain}"
    return reopened


def caption_points(svg, expected):
    labels = [
        (part.text, float(part.attrib["x"]), float(part.attrib["y"]))
        for part in ElementTree.fromstring(svg).iterfind(".//{*}text")
        if part.text not in {"Team", "Member"}
    ]
    assert sorted(t for t, _, _ in labels) == sorted(expected), (labels, expected)
    return {t: (x, y) for t, x, y in labels}


def check_endpoint_labels():
    cases = json.loads(subprocess.check_output(
        ["node", Path(__file__).with_name("captions.mjs")], timeout=60,
    ))
    assert len({case["source"] for case in cases}) == len(cases) == 56
    for case in cases:
        # Read source attributes independently, before either editor import.
        [dot] = pydot.graph_from_dot_data(case["source"])
        [edge] = dot.get_edges()
        fields = ("taillabel", "label", "headlabel")
        expected = {key: edge.get(key).strip('"') for key in fields if edge.get(key)}
        start, end = edge.get_source(), edge.get_destination()
        graph = nx.read_graphml(BytesIO(case["graphml"].encode()))
        [(a, b, label)] = graph.edges(data="label")
        assert graph.is_directed()
        assert (graph.nodes[a]["label"], graph.nodes[b]["label"]) == (start, end)
        assert label == "\n".join(expected.values()), (case["source"], label)
        assert signature(read_plain_graphml(case["graphml"].encode())) == signature(graph)
        before, after, moved = (
            caption_points(case[key], expected.values()) for key in ("before", "after", "moved")
        )
        for key, text in expected.items():
            x, y = after[text]
            dx, dy = moved[text][0] - x, moved[text][1] - y
            if "taillabel" in expected or "headlabel" in expected:
                # Only anchored labels have fixed positions. An ordinary caption
                # can move to avoid an obstacle when the path changes.
                assert math.dist(before[text], after[text]) < 0.05, case["source"]
                fraction = 1 if start == end else fields.index(key) / 2
                assert math.dist((dx, dy), (64 * fraction, 32 * fraction)) < 0.05, case["source"]
    print(f"pydot, NetworkX and igraph verified {len(cases)} DOT to GraphML label exchanges and SVG edits.")


def main():
    check_endpoint_labels()
    for kind in (nx.DiGraph, nx.MultiDiGraph, nx.Graph, nx.MultiGraph):
        original = routes(kind)
        edited = exchange(original)
        # Edit a node with incident edges and just one of the parallel links.
        for _, node in edited.nodes(data=True):
            if node["label"] == "東京\n港":
                node["label"] = "Quai rénové"
        for _, _, edge in edited.edges(data=True):
            if edge["label"] == "Express →":
                edge["label"] = "مباشر"
        assert signature(edited) != signature(original)
        # NetworkX can use the same key name for labels in both scopes.
        exchange(edited, named_keys=True)
        print(f"NetworkX and igraph verified {kind.__name__} before and after editing.")


if __name__ == "__main__":
    main()
