"""Check editable SVGs after an independent editor reserializes the document."""

import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.dom import Node, minidom


def source(root):
    if root.hasAttribute("content"):
        return root.getAttribute("content")
    metadata = root.getElementsByTagNameNS("http://www.w3.org/2000/svg", "metadata")
    if not metadata:
        return None
    return [(node.nodeType, node.data.strip()) for node in metadata[0].childNodes
            if node.nodeType in (Node.COMMENT_NODE, Node.TEXT_NODE) and node.data.strip()]


def check(directory):
    script = Path(__file__).with_suffix(".mjs")
    subprocess.run(["node", script, "generate", directory], check=True, timeout=30)
    env = dict(os.environ, HOME=str(directory), XDG_CACHE_HOME=str(directory / ".cache"),
               INKSCAPE_PROFILE_DIR=str(directory / ".inkscape"))
    inputs = sorted(directory.glob("*.svg"))
    assert len(inputs) == 4
    for path in inputs:
        doc = minidom.parseString(path.read_bytes())
        root = doc.documentElement
        expected = source(root)
        assert expected
        # Keep the same XML comments with no padding around the markers.
        for child in root.getElementsByTagName("metadata"):
            for node in child.childNodes:
                if node.nodeType == Node.COMMENT_NODE:
                    node.data = node.data.strip()
        path.write_bytes(doc.toxml(encoding="UTF-8"))
        for mode in ("plain", "regular"):
            output = f"{path.stem}-{mode}.svg"
            flags = ["--export-plain-svg"] if mode == "plain" else []
            subprocess.run(["inkscape", path.name, *flags, "--export-filename=" + output],
                           cwd=directory, env=env, check=True, timeout=20)
            result = minidom.parseString((directory / output).read_bytes())
            assert source(result.documentElement) == expected, output
        if root.hasAttribute("content"):
            root.removeAttribute("content")
        else:
            root.removeChild(root.getElementsByTagName("metadata")[0])
        assert source(root) is None
        (directory / f"{path.stem}-stripped.svg").write_bytes(doc.toxml(encoding="UTF-8"))
    subprocess.run(["node", script, "verify", directory], check=True, timeout=30)
    print("Checked eight Inkscape SVGs through editable save and reopen, plus four ordinary images.")


if __name__ == "__main__":
    with TemporaryDirectory() as temp:
        check(Path(temp))
