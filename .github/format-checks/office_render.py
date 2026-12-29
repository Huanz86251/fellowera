"""Open the five local synthetic exports in an isolated LibreOffice profile."""

from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory


# Each tuple represents a page. Check values facing the user, including a
# leading zero, a literal expression and a header repeated after a page break.
EXPECTED = {
    "diagram.pptx": [("Approval", "002"), ("=20/4",)],
    "worksheet.pptx": [("Region", "East", "West"), ("Region", "North")],
    "readings.xlsx": [("Station", "057", "120")],
    "edited.xlsx": [("Station", "63", "East", "120")],
    "report.docx": [("Inspection", "00042"), (), ("Approved",)],
}


def main(folder):
    with TemporaryDirectory() as path:
        work = Path(path)
        subprocess.run([
            "soffice", "-env:UserInstallation=" + (work / "profile").as_uri(),
            "--headless", "--norestore", "--convert-to", "pdf", "--outdir", work,
            *(folder / name for name in EXPECTED),
        ], timeout=180, check=True)
        for name, expected in EXPECTED.items():
            pdf = (work / name).with_suffix(".pdf")
            # Some versions return success even if one input could not be read.
            assert pdf.is_file(), f"LibreOffice did not render {name}"
            text = subprocess.check_output(
                ["pdftotext", "-layout", "-enc", "UTF-8", pdf, "-"], timeout=20,
            ).decode("utf-8")
            pages = text.removesuffix("\f").split("\f")
            assert len(pages) == len(expected), f"{name}: got {len(pages)} pages"
            for index, markers in enumerate(expected):
                for marker in markers:
                    assert marker in pages[index], f"{name} page {index + 1}: missing {marker!r}"
            if name in ("diagram.pptx", "worksheet.pptx"):
                # The label and the editable table may both look correct in
                # XML while the presentation reader still joins their lines.
                pairs = [("R&D", "OK"), ("B", "C")] if name == "diagram.pptx" else [("02", "03")]
                lines = [line.split() for line in pages[0].splitlines()]
                for first, second in pairs:
                    positions = [i for i, words in enumerate(lines) if first in words or second in words]
                    assert len(positions) == 2, (name, first, second, lines)
                    assert first in lines[positions[0]] and second in lines[positions[1]], name
            if name == "report.docx":
                # Writer joins raw Unicode separators even if the DOCX XML retains them.
                batches = [line.strip() for line in pages[2].split("\n") if "Batch" in line]
                assert batches == ["Batch41", "Batch42", "Batch43", "Batch44"], batches
            print(f"LibreOffice rendered {name} and verified all page markers ({len(pages)}).")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
