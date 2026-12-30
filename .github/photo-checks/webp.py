"""Check temporary WebP decode inputs with Pillow's native libwebp reader and writer."""

from io import BytesIO
import json
from pathlib import Path
import subprocess

from PIL import Image


PROFILE = Path("/usr/share/color/icc/compatibleWithAdobeRGB1998.icc").read_bytes()
XMP = (
    b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    b'<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:Label="TEST"/>'
    b'</rdf:RDF></x:xmpmeta> '
)


def encode(lossless, orientation, profile, first):
    image = Image.new("RGBA", (27, 17), (178, 93, 79, 164))
    image.paste((96, 173, 226, 221), (10, 4, 20, 12))
    exif = Image.Exif()
    exif.endian = "<" if first == b"EXIF" else ">"
    exif[274] = orientation
    exif[315] = "Synthetic author"
    buffer = BytesIO()
    image.save(buffer, "WEBP", lossless=lossless, exif=exif.tobytes(), icc_profile=profile, xmp=XMP)
    data = buffer.getvalue()
    if not first:
        return data
    # RFC 9649 allows metadata before ICCP. Move exactly one complete padded
    # chunk after VP8X without touching reconstruction order or frame bytes.
    start = data.rindex(first)
    length = int.from_bytes(data[start + 4:start + 8], "little")
    end = start + 8 + length + length % 2
    assert data[12:16] == b"VP8X" and 30 <= start < end <= len(data)
    return data[:30] + data[start:end] + data[30:start] + data[end:]


def read(data):
    with Image.open(BytesIO(data)) as image:
        assert image.format == "WEBP" and image.size == (27, 17) and image.n_frames == 1
        pixels = image.convert("RGBA")
        assert pixels.getchannel("A").getextrema() == (164, 221)
        return pixels.tobytes(), image.info["xmp"], dict(image.getexif()), image.info.get("icc_profile", b"")


def main():
    cases = []
    expected = []
    assert len(XMP) % 2 == 1
    for codec in ("VP8L", "VP8"):
        for first, orientation in ((None, 1), (b"XMP ", 2), (b"EXIF", 6)):
            name = f"{codec}-{(first or b'ICCP').decode().strip()}-first.webp"
            original = encode(codec == "VP8L", orientation, PROFILE, first)
            pixels, packet, tags, profile = read(original)
            assert (packet, tags, profile) == (XMP, {274: orientation, 315: "Synthetic author"}, PROFILE), name
            neutral = encode(codec == "VP8L", 1, b"", first)
            assert read(neutral) == (pixels, packet, {**tags, 274: 1}, b""), name
            cases.append({"name": name, "hex": original.hex()})
            expected.append((name, orientation, neutral))

    result = subprocess.check_output(["node", Path(__file__).with_suffix(".mjs")], input=json.dumps(cases), text=True)
    for actual, (name, orientation, neutral) in zip(json.loads(result), expected, strict=True):
        assert actual["managed"] and actual["orientation"] == orientation, f"{name} lost color or orientation"
        clean = bytes.fromhex(actual["hex"])
        reference = read(neutral)
        assert read(clean) == reference, f"{name} changed pixels or metadata"
        # A metadata-only change must be distinguishable even with identical pixels.
        damaged = read(clean.replace(b"TEST", b"EDIT"))
        assert damaged[0] == reference[0] and damaged[1] != reference[1], name
        # The same local encoder creates both files. Verify even the compressed
        # frame, alpha payload, RIFF length, feature flags and padding byte for byte.
        assert clean == neutral, f"{name} differs from the libwebp rewrite"
    print(f"Verified {len(cases)} WebP decode inputs against libwebp, including odd-length XMP and alpha.")


if __name__ == "__main__":
    main()
