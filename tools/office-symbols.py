"""Regenerate the Office-only monochrome fallback with fonttools 4.61.1."""

from pathlib import Path

from fontTools.misc.roundTools import otRound
from fontTools.misc.transform import Transform
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = Path(__file__).resolve().parents[1] / "public/engines"
SOURCE = ROOT / "pdf-edit"
OUTPUT = ROOT / "office-fonts" / "FellowEraSymbols-Regular.ttf"


def add_symbols(font, source):
    """Keep emoji shaping and add missing standalone symbols at the same scale."""
    existing = font.getBestCmap()
    glyphs = source.getGlyphSet()
    scale = font["head"].unitsPerEm / source["head"].unitsPerEm
    for code, key in sorted(source.getBestCmap().items()):
        # Skip control codes and basic Latin.
        if code < 0xA0 or code in existing:
            continue
        glyph = glyphs[key]
        drawing = DecomposingRecordingPen(glyphs)
        glyph.draw(drawing)
        pen = TTGlyphPen(None)
        drawing.replay(TransformPen(pen, Transform().scale(scale)))
        name = f"fe{code:04X}"
        font["glyf"][name] = pen.glyph()
        font["hmtx"][name] = (otRound(glyph.width * scale), otRound(glyph.lsb * scale))
        for t in font["cmap"].tables:
            if t.isUnicode() and (t.format == 12 or (code <= 65535 and t.format == 4)):
                t.cmap[code] = name


def build():
    # In LibreOffice WASM, fallback across separate symbol fonts can put
    # a glyph in another symbol's slot on a mixed line. Use one face.
    with TTFont(SOURCE / "NotoEmoji.ttf", recalcTimestamp=False) as font:
        instantiateVariableFont(font, {"wght": 400}, inplace=True)
        for tag in ["STAT", "vhea", "vmtx"]:
            if tag in font:
                del font[tag]
        names = font["name"]
        copyrights = [names.getDebugName(0)]

        for filename in ["NotoSansSymbols-Regular.ttf", "NotoSansSymbols2-Regular.ttf"]:
            with TTFont(SOURCE / filename) as symbol_font:
                copyrights.append(symbol_font["name"].getDebugName(0))
                add_symbols(font, symbol_font)
        # Preserve the license and its URL.
        for rec in list(names.names):
            if rec.nameID not in [13, 14]:
                names.names.remove(rec)
        for id_, value in {
            0: " ".join(copyrights),
            1: "FellowEra Symbols",
            2: "Regular",
            3: "1.000;FellowEraSymbols-Regular",
            4: "FellowEra Symbols Regular",
            5: "Version 1.000",
            6: "FellowEraSymbols-Regular",
            10: "Derived from Noto Emoji, Noto Sans Symbols and Noto Sans Symbols 2.",
        }.items():
            names.setName(value, id_, 3, 1, 0x409)
        font["OS/2"].recalcUnicodeRanges(font)
        font["head"].modified = font["head"].created
        OUTPUT.parent.mkdir(parents=True, exist_ok=True)
        font.save(OUTPUT)


if __name__ == "__main__":
    build()
