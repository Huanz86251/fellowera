"""Write one synthetic TIFF with a different orientation in each directory."""

from io import BytesIO
import sys

from PIL import Image, TiffImagePlugin

data = BytesIO()
with TiffImagePlugin.AppendingTiffWriter(data, new=True) as output:
    for orientation in range(1, 9):
        width, height = 53 + orientation, 27 + orientation
        # No symmetry, even on the grayscale pages. A mirror must change pixels.
        page = Image.new("RGB", (width, height))
        page.putdata([((13 * x + 9 * orientation) % 256, (41 * orientation + 7 * y) % 256,
                       (x + 53 * y + orientation) % 256)
                      for y in range(height) for x in range(width)])
        codec = ("packbits", "tiff_lzw", "tiff_adobe_deflate")[orientation % 3]
        mode = "L" if orientation % 2 else "RGB"
        page.convert(mode).save(output, format="TIFF", compression=codec, tiffinfo={274: orientation, 278: 8})
        output.newFrame()
    raw = data.getvalue()

# Some writers apply only the last orientation to all directories.
with Image.open(BytesIO(raw)) as doc:
    assert doc.n_frames == 8
    for i in range(8):
        doc.seek(i)
        tags = doc.tag_v2
        assert tags[274] == i + 1 and len(tags[273]) > 1
        assert tags[259] == (5, 8, 32773)[i % 3]

sys.stdout.buffer.write(raw)
