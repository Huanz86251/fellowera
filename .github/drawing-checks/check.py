"""Compare source SVG and editable round trips using an independent renderer."""

from io import BytesIO
import json
from pathlib import Path
import subprocess

from PIL import Image, ImageChops, ImageStat


def render(markup):
    png = subprocess.check_output(
        ["rsvg-convert", "--width", "320", "--height", "160"],
        input=markup.encode(), timeout=10,
    )
    with Image.open(BytesIO(png)) as image:
        # Premultiply transparent antialiased edges before comparing channels.
        return image.convert("RGBA").convert("RGBa")


def matches(original, exported):
    delta = ImageChops.difference(original, exported)
    # Allow minor differences in curve flattening and decimal coordinates.
    return max(ImageStat.Stat(delta).mean) <= 0.1 and max(hi for _, hi in delta.getextrema()) <= 32


def main():
    output = subprocess.check_output(["node", Path(__file__).with_name("roundtrip.mjs")], timeout=30)
    samples = json.loads(output)
    for sample in samples:
        original = render(sample["source"])
        if not original.getbbox() or not matches(original, render(sample["exported"])):
            raise ValueError(f"SVG round trip changed the artwork in {sample['name']}")
        print(f"librsvg matched {sample['name']}")

    source = samples[0]["source"]
    exported = render(samples[0]["exported"])
    for change in (source.replace("#1c783d", "#aa0000"), source.replace('x="10"', 'x="12"')):
        if matches(render(change), exported):
            raise ValueError("Failed to detect an incorrect colour or position")
    print("Detected a recoloured fill and a two-pixel displacement.")


if __name__ == "__main__":
    main()
