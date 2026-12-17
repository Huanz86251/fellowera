"""Rebuild the downloadable lesson projects and their reference outputs.

Run from any directory with Python 3, pdfLaTeX, BibTeX and Poppler installed.
Use the committed sources only. The website build does not need a TeX install.
"""
from pathlib import Path
import os
import re
import shutil
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
ARTICLES = ROOT / "learn"
ASSETS = ROOT / "public/learn/latex"
ENV = {**os.environ, "TZ": "UTC", "SOURCE_DATE_EPOCH": "1797465600", "FORCE_SOURCE_DATE": "1"}


def run(folder, *args):
    result = subprocess.run(args, cwd=folder, env=ENV, capture_output=True, timeout=60)
    if result.returncode:
        raise RuntimeError((result.stdout + result.stderr).decode(errors="replace")[-2400:])
    return result.stdout


def typeset(folder, name):
    run(folder, "pdflatex", "-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error", name + ".tex")


def build(source, work):
    name = source.name
    project = work / "project"
    project.mkdir()
    files = [Path("main.tex")]
    files += sorted(p.relative_to(source) for p in source.glob("sections/*.tex"))
    files += sorted(p.relative_to(source) for p in source.glob("*.bib"))
    for path in files:
        (project / path).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / path, project / path)
    if (source / "chart.tex").exists():
        shutil.copyfile(source / "chart.tex", work / "chart.tex")
        typeset(work, "chart")
        run(work, "pdftoppm", "-png", "-singlefile", "-r", "288", "chart.pdf", "project/counts")
        files.append(Path("counts.png"))
    with zipfile.ZipFile(work / "project.zip", "w") as archive:
        for path in files:
            archive.writestr(zipfile.ZipInfo(path.as_posix(), (2026, 12, 17, 0, 0, 0)),
                             (project / path).read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
    typeset(project, "main")
    if list(project.glob("*.bib")):
        run(project, "bibtex", "main")
        typeset(project, "main")
    typeset(project, "main")
    log = (project / "main.log").read_text(errors="replace")
    problems = re.findall(r"^.*(?:Warning:|Overfull|Missing character:).*$", log, re.M)
    if problems or "Output written on main.pdf (1 page," not in log:
        raise ValueError(f"{name}: {problems or 'Expected a single page'}")
    text = run(project, "pdftotext", "main.pdf", "-").decode().strip()
    if "??" in text or len(text) < 120:
        raise ValueError(f"{name}: check references and PDF text")
    run(project, "pdftoppm", "-png", "-singlefile", "-scale-to", "1100", "main.pdf", "preview")
    output = ASSETS / name
    output.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(work / "project.zip", output / "project.zip")
    shutil.copyfile(project / "main.pdf", output / "example.pdf")
    shutil.copyfile(project / "preview.png", output / "preview.png")
    print(f"{name}: {len(files)} source files, 1 page, {text.splitlines()[0]}")


if __name__ == "__main__":
    (ROOT / ".local").mkdir(exist_ok=True)
    for main in sorted(ARTICLES.glob("*/main.tex")):
        with tempfile.TemporaryDirectory(dir=ROOT / ".local") as tmp:
            build(main.parent, Path(tmp))
