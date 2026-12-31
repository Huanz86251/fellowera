"""Generate only known valid synthetic 8-bit test streams with libpng."""

from ctypes import CDLL, CFUNCTYPE, POINTER, byref, c_char_p, c_int, c_size_t, c_uint32, c_void_p, string_at
from ctypes.util import find_library
from io import BytesIO
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zlib import compress, decompress
from random import Random

from PIL import Image

library = find_library("png16")
if not library:
    raise RuntimeError("Install the libpng16 runtime.")
png = CDLL(library)
write_callback = CFUNCTYPE(None, c_void_p, c_void_p, c_size_t)


def function(name, restype, *args):
    f = getattr(png, name)
    f.restype = restype
    f.argtypes = args
    return f


version = function("png_get_libpng_ver", c_char_p, c_void_p)
new = function("png_create_write_struct", c_void_p, c_char_p, c_void_p, c_void_p, c_void_p)
info = function("png_create_info_struct", c_void_p, c_void_p)
destroy = function("png_destroy_write_struct", None, POINTER(c_void_p), POINTER(c_void_p))
set_write = function("png_set_write_fn", None, c_void_p, c_void_p, write_callback, c_void_p)
header = function("png_set_IHDR", None, c_void_p, c_void_p, c_uint32, c_uint32, *[c_int] * 5)
select = function("png_set_filter", None, c_void_p, c_int, c_int)
begin = function("png_write_info", None, c_void_p, c_void_p)
row = function("png_write_row", None, c_void_p, c_char_p)
end = function("png_write_end", None, c_void_p, c_void_p)


def image_chunks(data):
    offset = 8
    while offset < len(data):
        n = int.from_bytes(data[offset : offset + 4], "big")
        if data[offset + 4 : offset + 8] == b"IDAT":
            yield offset + 8, offset + 8 + n
        offset += n + 12


def compressed(raw, width, height, channels, selector=5):
    assert len(raw) == width * height * channels and channels in (1, 3) and selector in range(6)
    data = bytearray()

    @write_callback
    def append(_, start, length):
        data.extend(string_at(start, length))

    p = c_void_p(new(version(None), None, None, None))
    assert p.value
    meta = c_void_p(info(p))
    try:
        assert meta.value
        set_write(p, None, append, None)
        header(p, meta, width, height, 8, 0 if channels == 1 else 2, 0, 0, 0)
        # PNG_FILTER_NONE is 0x08. Higher bits enable Sub, Up, Average, Paeth.
        select(p, 0, 0xF8 if selector == 5 else 8 << selector)
        begin(p, meta)
        size = width * channels
        for index in range(0, len(raw), size):
            row(p, raw[index : index + size])
        end(p, meta)
    finally:
        destroy(byref(p), byref(meta))
    with Image.open(BytesIO(data)) as decoded:
        assert decoded.tobytes() == raw
    return b"".join(data[start:end] for start, end in image_chunks(data))


WIDTH, HEIGHT = 19, 63
cases, expected = [], []


def add(label, channels, color, predictor, pixels, mask=None, alpha_predictor=None, layout="direct"):
    reference = Image.frombytes("L" if channels == 1 else "RGB", (WIDTH, HEIGHT), pixels).convert("RGB")
    if mask:
        reference.putalpha(Image.frombytes("L", (WIDTH, HEIGHT), gray))
    cases.append(
        dict(
            name=label,
            layout=layout,
            width=WIDTH,
            height=HEIGHT,
            channels=channels,
            color=color.hex(),
            predictor=predictor,
            alpha=mask.hex() if mask else None,
            alphaPredictor=alpha_predictor,
        )
    )
    expected.append(reference)


# ISO 32000-1 §7.4.4.4. Require the fixed selectors on every row and
# verify that the adaptive image exercises all five filters.
gray = Random(124).randbytes(WIDTH * HEIGHT)
# Independent color and mask bytes expose accidental plane substitution.
rgb = Random(987).randbytes(WIDTH * HEIGHT * 3)
planes = {}
for channels, samples in ((1, gray), (3, rgb)):
    for predictor in range(10, 16):
        stream = compressed(samples, WIDTH, HEIGHT, channels, predictor - 10)
        selectors = decompress(stream)[:: 1 + WIDTH * channels]
        assert set(selectors) == (set(range(5)) if predictor == 15 else {predictor - 10})
        planes[channels, predictor] = stream
        for layout in ("direct", "array", "array-ref", "item-ref", "number", "Filter", "ColorSpace",
                       "DecodeParms", "endpoints"):
            add(f"{channels}ch predictor {predictor} {layout}", channels, stream, predictor, samples, layout=layout)
for color, alpha in ((15, 15), (14, 15), (15, 14), (11, 13)):
    add(f"RGB {color} and mask {alpha}", 3, planes[3, color], color, rgb, planes[1, alpha], alpha)

add("indirect RGB and mask arrays", 3, planes[3, 13], 13, rgb, planes[1, 14], 14, layout="shared")
add("indirect RGB and mask endpoints", 3, planes[3, 11], 11, rgb, planes[1, 13], 13, layout="endpoints")

# Invalid filter and predictor values must not produce a PNG. Changing a
# sample in a valid row must survive decoding and fail the pixel comparison.
valid = len(cases)
add("inverted gray", 1, planes[1, 11], 11, gray, layout="inverted")
add("inverted RGB", 3, planes[3, 12], 12, rgb, layout="inverted")
add("inverted mask", 3, planes[3, 11], 11, rgb, planes[1, 13], 13, layout="inverted-mask")
rendered = len(cases)
rows = bytearray(decompress(planes[3, 10]))
rows[0] = 5
add("invalid row", 3, compress(rows), 15, rgb)
for value in (9, 16, 10.5):
    add(f"invalid predictor {value}", 3, planes[3, 10], value, rgb)
rows[0] = 0
rows[1] ^= 1
add("changed sample", 3, compress(rows), 10, rgb)

with TemporaryDirectory() as directory:
    folder = Path(directory)
    # An odd width and low compressibility exercise row boundaries and multiple IDAT chunks.
    stamp = {"width": 257, "height": 129}
    pixels_rgba = Random(31).randbytes(stamp["width"] * stamp["height"] * 4)
    (folder / "stamp.rgba").write_bytes(pixels_rgba)
    request = json.dumps({"cases": cases, "stamp": stamp})
    status = json.loads(
        subprocess.check_output(
            ["node", Path(__file__).with_suffix(".mjs"), folder], input=request, text=True, timeout=30
        )
    )
    subprocess.run(
        ["pdfimages", "-png", "-l", str(valid), folder / "scans.pdf", folder / "poppler"], check=True, timeout=20
    )
    offset = 0
    for ref in expected[:valid]:
        with Image.open(folder / f"poppler-{offset:03}.png") as native:
            assert native.size == ref.size
            assert native.convert("RGB").tobytes() == ref.convert("RGB").tobytes()
        offset += 1
        if ref.mode == "RGBA":
            with Image.open(folder / f"poppler-{offset:03}.png") as mask:
                assert mask.convert("L").tobytes() == ref.getchannel("A").tobytes()
            offset += 1
    # Stored samples alone cannot prove that a Decode mapping is neutral.
    # Render every valid layout and require each inverted control to differ.
    subprocess.run(
        ["pdftoppm", "-r", "72", "-l", str(rendered), folder / "scans.pdf", folder / "page"],
        check=True, timeout=20,
    )
    first = {}
    for index, case in enumerate(cases[:rendered]):
        key = "mask" if case["alpha"] else case["channels"]
        with Image.open(folder / f"page-{index + 1:03}.ppm") as page:
            assert page.size == (WIDTH, HEIGHT)
            pixels = page.tobytes()
        assert (first.setdefault(key, pixels) == pixels) == (index < valid), case["name"]
    assert status[valid:rendered] == ["scan-encoding"] * 3
    assert status[rendered:-1] == ["load-encoding", "scan-encoding", "scan-encoding", "scan-encoding"]
    failures = [case["name"] for case, result in zip(cases[:valid], status[:valid], strict=True) if result != "ready"]
    assert not failures, f"Valid images skipped after {offset} Poppler plane matches: {failures}"
    indices = [*range(valid), len(cases) - 1]
    stamp_path = folder / "stamp.png"
    images = [folder / f"{i}.png" for i in indices] + [stamp_path]
    subprocess.run(["pngcheck", "-q", *images], check=True, timeout=10)
    with Image.open(stamp_path) as result:
        assert result.size == (stamp["width"], stamp["height"]) and result.mode == "RGBA"
        assert result.tobytes() == pixels_rgba
    # Pixel decoders can accept a bad checksum. Flip one bit in the final IDAT CRC only.
    damaged = bytearray(stamp_path.read_bytes())
    _, crc_offset = list(image_chunks(damaged))[-1]
    damaged[crc_offset] ^= 1
    control = subprocess.run(["pngcheck", "-q"], input=damaged, capture_output=True, timeout=5)
    report = (control.stdout + control.stderr).lower()
    assert control.returncode > 0 and b"crc" in report and b"idat" in report, report
    print(f"pngcheck verified {len(images)} PNGs and rejected the IDAT checksum control.")
    for i in indices:
        with Image.open(folder / f"{i}.png") as result:
            assert result.size == expected[i].size and result.mode == expected[i].mode
            assert (result.tobytes() == expected[i].tobytes()) == (i < valid), cases[i]["name"]
    print(f"libpng and Poppler verified {offset} planes in {valid} PDF images and eight controls.")
