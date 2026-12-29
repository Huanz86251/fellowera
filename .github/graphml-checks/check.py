"""Exchange editable graphs with NetworkX using only synthetic, in-memory data."""

from collections import Counter
from io import BytesIO
from pathlib import Path
import subprocess

import networkx as nx


def routes(kind):
    graph = kind()
    graph.add_node("gate", label="Gate <A & B>")
    graph.add_node("quay", label="東京\n港")
    graph.add_node("depot", label="المستودع")
    graph.add_node("island", label="Île 🏝️")
    graph.add_edge("gate", "quay", label="Express →")
    graph.add_edge("quay", "depot", label="貨物")
    graph.add_edge("depot", "depot", label="Inspect")
    if graph.is_directed():
        graph.add_edge("depot", "quay", label="Retour")
    if graph.is_multigraph():
        graph.add_edge("gate", "quay", label="Local")
    return graph


def signature(graph):
    # Drawing IDs change on import. The distinct labels identify our endpoints.
    labels = {key: node["label"] for key, node in graph.nodes(data=True)}
    edges = Counter()
    for start, end, label in graph.edges(data="label"):
        a, b = labels[start], labels[end]
        if not graph.is_directed() and b < a:
            a, b = b, a
        edges[a, b, label] += 1
    return graph.is_directed(), graph.is_multigraph(), Counter(labels.values()), edges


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
    return reopened


def main():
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
        print(f"NetworkX verified {kind.__name__} before and after editing.")


if __name__ == "__main__":
    main()
