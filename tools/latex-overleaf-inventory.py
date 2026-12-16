"""Record only files measured in the pinned browser TeX runtime."""

from hashlib import sha256
import json
from pathlib import Path
import re
import sys
import tarfile


ROOT = Path(__file__).resolve().parents[1]
GLYPHTEX_OPTIONAL_DEPENDENCIES = {
    "east-asian-macros-v2": ["science", "opentype-fonts"],
    "unicode-math-local": ["science", "opentype-fonts"],
    "qrcode-local": ["writing", "review"],
}


def read_json(path):
    return json.loads(path.read_bytes())


def digest(path):
    with path.open("rb") as source:
        return sha256(source.read()).hexdigest()


def filenames(names):
    return {Path(name).name for name in names if name.endswith((".sty", ".cls"))}


def archive_files(path):
    with tarfile.open(path) as archive:
        return filenames(item.name for item in archive if item.isfile())


def siglum_inventory(root):
    release = read_json(root / "runtime.json")
    digest_text = (ROOT / "tools/latex-runtime.mjs").read_text()
    expected = re.search(r"const manifestSha = '([0-9a-f]{64})';", digest_text)[1]
    assert digest(root / "runtime.json") == expected
    bundled = set()
    for name, metadata in release["files"].items():
        if not name.endswith(".meta.json"):
            continue
        catalog = root / name
        assert digest(catalog) == metadata["sha256"], name
        bundled.update(filenames(record["name"] for record in read_json(catalog)["files"]))
    declarations = (ROOT / "src/latex/texlive-packages.js").read_text()
    pins = re.findall(r"^[ \t]+['\"]?([\w-]+)['\"]?: '([0-9a-f]{64})',", declarations, re.MULTILINE)
    assert pins
    archives = {}
    for package, expected in pins:
        path = root / "api" / "texlive" / package
        assert digest(path) == expected, package
        files = archive_files(path) - bundled
        if files:
            archives[package] = [expected, path.stat().st_size, sorted(files)]
    return {"bundled": sorted(bundled), "archives": archives}



def glyphtex_optional_archives(declarations, bundled):
    subdir = re.search(r"const glyphtexRuntime = '([^']+)';", declarations)[1]
    root = ROOT / "public" / subdir
    notices = (root / "NOTICE.md").read_text()
    metadata = {
        name: (int(size.replace(",", "")), digest)
        for name, size, digest in re.findall(
            r"^\| ([\w-]+)\.tar\.gz \| ([\d,]+) \| ([a-f0-9]{64}) \|$", notices, re.MULTILINE
        )
    }
    optional = re.search(r"export const glyphtexOptionalPackages = Object\.freeze\(\{(.*?)\}\);", declarations, re.DOTALL)[1]
    packages = {}
    for file, name in re.findall(r"'([^']+\.(?:sty|cls))': '([\w-]+)'", optional):
        packages.setdefault(name, set()).add(file)
    assert packages, "GlyphTeX optional package triggers were not found"
    archives = {}
    for name, triggers in packages.items():
        size, expected = metadata[name]
        path = root / (name + ".tar.gz")
        assert path.stat().st_size == size and digest(path) == expected, name
        assert triggers <= archive_files(path), name
        dependencies = (["index-basics"] if name.startswith("index-") and name != "index-basics"
                        else GLYPHTEX_OPTIONAL_DEPENDENCIES.get(name, []))
        archives[name] = [size, dependencies, sorted(triggers - bundled)]
    return archives

def glyphtex_inventory(root):
    bundle = root / "tectonic-bundle.tar.gz"
    declarations = (ROOT / "src/latex/runtime-config.js").read_text()
    expected = re.search(r"const glyphtexBundleSha256 = '([0-9a-f]{64})';", declarations)[1]
    assert digest(bundle) == expected
    index = read_json(root / "packs" / "packs-index.json")
    bundled = archive_files(bundle)
    archives = {}
    for pack in index["packs"]:
        name = pack["id"]
        path = root / "packs" / ("pack-" + name + ".tar.gz")
        assert path.stat().st_size == pack["bytes"], name
        assert digest(path).startswith(pack["hash"]), name
        files = {file for file in archive_files(path) - bundled if index["provides"].get(file) == name}
        if files:
            archives[name] = [pack["bytes"], pack["requires"], sorted(files)]
    archives.update(glyphtex_optional_archives(declarations, bundled))
    return {"bundleSha256": expected, "bundled": sorted(bundled), "archives": archives}


if __name__ == "__main__":
    siglum, glyphtex = map(Path, sys.argv[1:])
    inventory = {"siglum": siglum_inventory(siglum), "glyphtex": glyphtex_inventory(glyphtex)}
    print(json.dumps(inventory, indent=2, sort_keys=True))
