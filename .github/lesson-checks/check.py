"""Build the actual lesson downloads and compare them with the published examples."""

import os
from pathlib import Path
import re
import stat
import subprocess
from tempfile import TemporaryDirectory
import unicodedata
from zipfile import ZipFile

from PIL import Image, ImageChops, ImageStat

ROOT = Path(__file__).resolve().parents[2]
LESSONS = ROOT / "learn"
DOWNLOADS = ROOT / "public/learn/latex"

# Report malformed commands, unbalanced delimiters and unclosed math, without style advice.
CHKTEX = ["chktex", "-q", "-v0", "-I0", "-L", "-nall", "-e9", "-e10", "-e14", "-e15", "-e16", "-e17"]
LATEX = ["pdflatex", "-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error"]


def run(folder, *args):
    env = {
        "PATH": os.environ["PATH"], "HOME": str(folder), "TZ": "UTC", "LC_ALL": "C.UTF-8",
        "openin_any": "p", "openout_any": "p", "SOURCE_DATE_EPOCH": "1797465600", "FORCE_SOURCE_DATE": "1",
    }
    if "CHKTEXRC" in os.environ:
        env["CHKTEXRC"] = os.environ["CHKTEXRC"]
    result = subprocess.run(args, cwd=folder, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=40)
    output = (result.stdout + result.stderr).decode(errors="replace")
    if result.returncode:
        raise RuntimeError(f"{args[0]} failed in {folder.name}\n{output[-2000:]}")
    return output


def unpack(source, download, folder):
    # Reconstruct regular files only, using paths selected from the source tree.
    paths = {p.relative_to(source).as_posix(): p for p in source.rglob("*")
             if p.suffix in (".tex", ".bib") and p != source / "chart.tex"}
    if (source / "chart.tex").is_file():
        paths["counts.png"] = None
    with ZipFile(download / "project.zip") as archive:
        if sorted(archive.namelist()) != sorted(paths):
            raise ValueError(f"{source.name}: ZIP members differ from lesson sources")
        for name, original in paths.items():
            info = archive.getinfo(name)
            # Enforce the editor’s 2 MiB source and 32 MiB image import limits.
            size_limit = (2 if original else 32) * 1024 * 1024
            if stat.S_ISLNK(info.external_attr >> 16) or info.file_size > size_limit:
                raise ValueError(f"Unexpected lesson member {name}")
            data = archive.read(info)
            if original and (not original.resolve().is_relative_to(source) or data != original.read_bytes()):
                raise ValueError(f"{source.name}: download is stale for {name}")
            target = folder / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)


def pdf_text(folder, pdf):
    text = run(folder, "pdftotext", pdf, "-")
    if text.count("\f") != 1 or "??" in text or len(text.strip()) < 120:
        raise ValueError(f"{pdf}: expected a single readable page with resolved references")
    return " ".join(unicodedata.normalize("NFKC", text).split())


def compile_project(folder):
    run(folder, *LATEX, "main.tex")
    if list(folder.glob("*.bib")):
        if "Warning--" in run(folder, "bibtex", "main"):
            raise ValueError(f"{folder.name}: BibTeX warning")
        run(folder, *LATEX, "main.tex")
    run(folder, *LATEX, "main.tex")
    log = (folder / "main.log").read_text(errors="replace")
    if problems := re.findall(r"^.*(?:Warning:|Missing character:|Overfull).*$", log, re.M):
        raise ValueError(f"{folder.name}: {problems}")
    return pdf_text(folder, "main.pdf")


def check_chart(source, download, folder):
    chart_source = source / "chart.tex"
    if chart_source.is_symlink():
        raise ValueError("Expected a local chart source")
    (folder / "chart.tex").write_bytes(chart_source.read_bytes())
    run(folder, *CHKTEX, "chart.tex")
    run(folder, *LATEX, "chart.tex")
    run(folder, "pdftoppm", "-png", "-singlefile", "-r", "288", "chart.pdf", "chart")
    run(folder, "pdfimages", "-png", download / "example.pdf", "figure")
    with Image.open(folder / "counts.png") as chart, Image.open(folder / "figure-000.png") as embedded:
        if chart.size != embedded.size or ImageChops.difference(chart.convert("RGB"), embedded.convert("RGB")).getbbox():
            raise ValueError("The example PDF and the download contain different charts")
        # Allow minor rasterizer differences across TeX Live and Poppler versions.
        with Image.open(folder / "chart.png") as rebuilt:
            diff = ImageChops.difference(chart.convert("RGB"), rebuilt.convert("RGB"))
            if chart.size != rebuilt.size or max(ImageStat.Stat(diff).mean) > 1:
                raise ValueError("The downloaded chart no longer matches chart.tex")


def exercise_citation(folder):
    main = folder / "main.tex"
    old = "four small data sets."
    new = r"four small data sets~\cite{anscombe1973}."
    source = main.read_text()
    if source.count(old) != 1 or new not in (LESSONS / "references/lesson.html").read_text():
        raise ValueError("The citation exercise and example are out of sync")
    main.write_text(source.replace(old, new))
    result = compile_project(folder)
    entries = (folder / "main.bbl").read_text()
    for key in ("anscombe1973", "matejka2017"):
        if r"\bibitem{" + key + "}" not in entries:
            raise ValueError(f"Missing bibliography entry for {key}")
    if "1973" not in result or "2017" not in result:
        raise ValueError("The citation exercise did not produce both references")


def check_examples():
    with TemporaryDirectory() as directory:
        folder = Path(directory)
        tex = folder / "main.tex"
        tex.write_text(r"\begin{itemize}\item First\end{enumerate}")
        try:
            run(folder, *CHKTEX, "main.tex")
        except RuntimeError as error:
            if "itemize" not in str(error) or "enumerate" not in str(error):
                raise
        else:
            raise ValueError("ChkTeX accepted mismatched environments")
        tex.write_text(r"\documentclass{article}\begin{document}See~\ref{missing}.\end{document}")
        try:
            compile_project(folder)
        except ValueError as error:
            if "undefined" not in str(error):
                raise
        else:
            raise ValueError("An unresolved cross-reference passed the log check")
        print("Rejected a mismatched environment and an unresolved reference.")


def main():
    check_examples()
    lessons = {path.parent.name for path in LESSONS.glob("*/lesson.html")}
    sources = {path.parent.name for path in LESSONS.glob("*/main.tex")}
    downloads = {path.parent.name for path in DOWNLOADS.glob("*/project.zip")}
    if not lessons or lessons != sources or lessons != downloads:
        raise ValueError(f"Lesson/source/download mismatch: {(lessons ^ downloads) | (lessons ^ sources)}")
    for slug in sorted(lessons):
        source, download = LESSONS / slug, DOWNLOADS / slug
        with TemporaryDirectory() as directory:
            folder = Path(directory) / slug
            folder.mkdir()
            unpack(source, download, folder)
            for tex in sorted(folder.rglob("*.tex")):
                run(folder, *CHKTEX, tex.relative_to(folder))
            if compile_project(folder) != pdf_text(folder, download / "example.pdf"):
                raise ValueError(f"{slug}: compiled text differs from the published PDF")
            if (source / "chart.tex").exists():
                check_chart(source, download, folder)
            if slug == "references":
                exercise_citation(folder)
            print(f"{slug}: ZIP, source, references and published PDF checked", flush=True)


if __name__ == "__main__":
    main()
