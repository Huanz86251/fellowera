"""Assemble the optional GlyphTeX packages from the pinned local TeX Live assets."""

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / ".local/latex-runtime"
EAST_ASIAN_PACKAGES = ("ctex", "xecjk", "zhnumber", "l3packages")
PACKAGES = {
    "index-basics": ("imakeidx", "xkeyval"),
    "index-symbols": ("koma-script", "nomencl", "siunitx"),
    "index-glossaries": ("datatool", "glossaries", "mfirstuc", "textcase", "tracklang", "xfor"),
    "companion-references": (),
    "east-asian-macros": EAST_ASIAN_PACKAGES,
    "east-asian-macros-v2": EAST_ASIAN_PACKAGES,
    "unicode-math-local": ("unicode-math", "lm-math"),
    "qrcode-local": ("qrcode",),
    "chemfig-local": ("chemfig", "simplekv"),
}
XE_OPTIONAL_BUILD_INPUTS = {
    "api/texlive/unicode-math": "b942cda7caec4a597f839890af02553aaad319a873579a41e19344a95747633d",
    "api/texlive/lm-math": "876211c73c151423bb4d1fc17064847e09436ffbfd183d7f0078a1fa8ba9c387",
    "api/texlive/qrcode": "7f607ef8401ae4d5e51a477c63179ad122e095e47c49d8e9e69173cfc4a835c7",
    "api/texlive/chemfig": "039b8f341381569e2fb2bd13e1ac51e9da9e6de4414150ece61b29d590c4844b",
}
XE_OPTIONAL_RELEASE = "https://packages.siglum.org/releases/tl2026-0cc2592f50103429/"
FIX_CM = "tex/latex/base/fix-cm.sty"
CORE_FILES = (
    "tex/generic/iftex/ifluatex.sty", "tex/generic/iftex/iftex.sty", "tex/generic/iftex/ifxetex.sty",
    "tex/latex/base/makeidx.sty", "tex/latex/tools/multicol.sty",
)
BUNDLED_FILES = {
    "index-basics": {"core": CORE_FILES},
    "east-asian-macros": {"core": (FIX_CM,)},
    "east-asian-macros-v2": {"core": (FIX_CM, "tex/latex/tools/indentfirst.sty")},
    "unicode-math-local": {"core": (FIX_CM,)},
    "companion-references": {
        "core": ("tex/latex/tools/xr.sty",),
        "hyperref": ("tex/latex/hyperref/xr-hyper.sty",),
    },
}
KOMA_FILES = {"tocbasic.sty", "scrbase.sty", "scrlfile.sty", "scrlfile-hook.sty", "scrlogo.sty"}


def read_verified(manifest, name):
    path = RUNTIME / name
    optional_sha = XE_OPTIONAL_BUILD_INPUTS.get(name)
    if optional_sha and not path.is_file():
        data = subprocess.check_output([
            "curl", "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
            "--max-time", "60", XE_OPTIONAL_RELEASE + name + "?tlYear=2026",
        ])
    else:
        data = path.read_bytes()
    expected = optional_sha or manifest[name]["sha256"]
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"The pinned TeX resource differs: {name}")
    return data


def package_files(manifest, group):
    if group in BUNDLED_FILES:
        file_map = json.loads(read_verified(manifest, "file-manifest.json"))
        for bundle, paths in BUNDLED_FILES[group].items():
            data = gzip.decompress(read_verified(manifest, bundle + ".data.gz"))
            for path in paths:
                entry = file_map["/texlive/texmf-dist/" + path]
                if entry["bundle"] != bundle:
                    raise ValueError(f"The pinned base file moved: {path}")
                yield path.rsplit("/", 1)[-1], data[entry["start"]:entry["end"]]
    for package in PACKAGES[group]:
        content = read_verified(manifest, "api/texlive/" + package)
        with tarfile.open(fileobj=io.BytesIO(content), mode="r:xz") as archive:
            for member in archive:
                relative = member.name.removeprefix("./").removeprefix("texmf-dist/")
                mapping = package == "xecjk" and relative.startswith("fonts/misc/xetex/fontmapping/xecjk/")
                math_font = package == "lm-math" and relative == "fonts/opentype/public/lm-math/latinmodern-math.otf"
                if not member.isfile() or not (relative.startswith(("tex/", "makeindex/")) or
                                               (mapping and relative.endswith(".tec")) or math_font):
                    continue
                name = relative.rsplit("/", 1)[-1]
                if package == "koma-script" and name not in KOMA_FILES:
                    continue
                yield name, archive.extractfile(member).read()


def assemble(manifest, group, target):
    files = {}
    for name, content in package_files(manifest, group):
        if name in files and files[name] != content:
            raise ValueError(f"Conflicting GlyphTeX package name: {name}")
        files[name] = content

    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("wb") as output, gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode="w", format=tarfile.USTAR_FORMAT) as archive:
            for name, content in sorted(files.items()):
                entry = tarfile.TarInfo(name)
                entry.size = len(content)
                archive.addfile(entry, io.BytesIO(content))
    data = target.read_bytes()
    print(f"{target.name} {len(files)} runtime files, {len(data)} bytes, SHA-256 {hashlib.sha256(data).hexdigest()}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    directory = parser.parse_args().directory
    command = "import { runtimeFiles } from './tools/latex-runtime.mjs'; console.log(JSON.stringify(await runtimeFiles()));"
    manifest = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", command], cwd=ROOT))
    if not manifest:
        raise ValueError("Prepare the pinned TeX Live assets with npm run latex:assets.")
    for group in PACKAGES:
        assemble(manifest, group, directory / (group + ".tar.gz"))
