"""Read shipped learning materials, images, fonts and compilation resources offline."""

from decimal import Decimal
import json
from pathlib import Path
import subprocess
import tarfile
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from fontTools.ttLib import TTFont
from PIL import Image


def run(*args):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, timeout=60).stdout


def check_fonts(files):
    # Each PDF editing font must still map representative characters from its script.
    scripts = {
        "NotoSans": "AbéΣЯ", "NotoSerif": "AbéΣЯ", "NotoEmoji": "😀",
        "NotoSansCJKsc": "字あカ한", "NotoSansSymbols": "ⓐ", "NotoSansSymbols2": "★✓",
        "NotoSansArabic": "ارد", "NotoSansArmenian": "Ա", "NotoSansBengali": "অ",
        "NotoSansDevanagari": "क", "NotoSansEthiopic": "አ", "NotoSansGeorgian": "კ",
        "NotoSansGujarati": "ક", "NotoSansGurmukhi": "ਪ", "NotoSansHebrew": "ש",
        "NotoSansKannada": "ಅ", "NotoSansKhmer": "ក", "NotoSansLao": "ກ",
        "NotoSansMalayalam": "മ", "NotoSansMyanmar": "မ", "NotoSansOriya": "ତ",
        "NotoSansSinhala": "ක", "NotoSansTamil": "ம", "NotoSansTelugu": "క", "NotoSansThai": "ข",
    }
    with TemporaryDirectory() as directory:
        for path in files:
            run("ots-sanitize", path, Path(directory) / "sanitized.ttf")
            if path.parent.name == "pdf-edit":
                with TTFont(path) as font:
                    cmap = font.getBestCmap()
                    assert cmap, f"No Unicode mapping in {path}"
                    for char in scripts.pop(path.stem.removesuffix("-Regular"), ""):
                        assert cmap.get(ord(char)) not in (None, ".notdef"), f"Missing {char} in {path}"
    assert not scripts, f"Missing PDF fonts: {list(scripts)}"


def check_images(files):
    for path in files:
        with Image.open(path) as image:
            image.verify()
        with Image.open(path) as image:
            image.load()


def check_archives(files):
    for path in files:
        if path.suffix == ".zip":
            with ZipFile(path) as archive:
                assert archive.namelist() and archive.testzip() is None, path
                if path.name == "project.zip":
                    assert "main.tex" in archive.namelist(), path
        else:
            run("xz" if path.suffix == ".xz" else "gzip", "-t", path)
            with tarfile.open(path, "r:*") as archive:
                assert any(item.isfile() for item in archive), path


def check_captions(video, captions):
    # Decode the entire video and compare the cue timings against its video stream.
    run("ffmpeg", "-nostdin", "-v", "error", "-xerror", "-threads", "2", "-i", video, "-map", "0:v:0", "-f", "null", "-")
    probe = ["ffprobe", "-v", "error", "-of", "json"]
    info = json.loads(run(*probe, "-select_streams", "v:0", "-show_entries", "stream=duration", video))
    duration = Decimal(info["streams"][0]["duration"])
    cues = json.loads(run(*probe, "-show_entries", "packet=pts_time,duration_time,size", captions))["packets"]
    assert cues and len(cues) == captions.read_text(encoding="utf-8").count("-->"), captions
    previous = 0
    for cue in cues:
        start = Decimal(cue["pts_time"])
        end = start + Decimal(cue["duration_time"])
        assert previous <= start < end <= duration + Decimal("0.05") and int(cue["size"]) > 0, cue
        previous = end
    print(f"Verified {duration:.2f} seconds of video and {len(cues)} English caption cues.")


def main():
    tracked = run("git", "ls-files", "-z", "--", "public").decode().split("\0")
    paths = [Path(name) for name in tracked if name]
    for check, suffixes in [
        (check_fonts, {".woff2", ".woff", ".ttf", ".otf"}),
        (check_images, {".webp", ".png", ".jpg", ".jpeg"}),
        (check_archives, {".gz", ".xz", ".zip", ".tgz"}),
    ]:
        files = [path for path in paths if path.suffix.lower() in suffixes]
        assert files, f"No assets for {check.__name__}"
        check(files)
        print(f"{check.__name__} passed for {len(files)} files.")
    modules = [path for path in paths if path.suffix == ".wasm"]
    assert modules, "Missing WebAssembly engines"
    for path in modules:
        run("wasm-validate", path)
    print(f"Validated {len(modules)} WebAssembly engines.")
    check_captions("public/media/fellowera-latex-mcp.mp4", Path("public/media/fellowera-latex-mcp.en.vtt"))


if __name__ == "__main__":
    main()
