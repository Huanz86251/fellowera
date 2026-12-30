"""Read actual ink, including the gaps between dashes in a printed legend."""

from base64 import b64decode
from collections import Counter
from io import BytesIO
from itertools import product
import json
from pathlib import Path
import subprocess

from PIL import Image


def run(*args, data=None):
    return subprocess.run(args, input=data, capture_output=True, check=True, timeout=20).stdout


def pieces(xs):
    # A single dot from antialiasing must not count as a whole dash.
    starts = [x for x in xs if x - 1 not in xs]
    return sum(x + 1 in xs and x + 2 in xs for x in starts)


def check_ink(image, estimate):
    axis = (89, 108, 99)
    blue = (34, 77, 147)
    legend = (86, 109, 98)
    points = {axis: [], blue: [], legend: []}
    # Allow a rounding step when converting PDF colors to 8-bit RGB.
    palette = {(r + dr, g + dg, b + db): (r, g, b) for r, g, b in points
               for dr, dg, db in product(range(-1, 2), repeat=3)}
    for i, color in enumerate(image.getdata()):
        if color in palette:
            points[palette[color]].append((i % image.width, i // image.width))

    # Fit to the two printed axes, without importing the chart layout.
    xs, ys = zip(*points[axis])
    left, right = min(xs), max(xs)
    top, bottom = min(ys), Counter(ys).most_common(1)[0][0]
    dx = (right - left) / 4
    dy = (bottom - top) / 15
    assert dx > 150 and dy > 20
    ink = set(points[blue])
    values = [0, 6, 4, 2, 9]
    for index, value in enumerate(values):
        x, y = round(left + index * dx), round(bottom - (value + 5) * dy)
        if index == 2 and not estimate:
            continue
        # A filled observation or the white center of an estimated point.
        if index == 2:
            assert image.getpixel((x, y)) == (255, 255, 255), 'The estimate must be hollow'
        else:
            assert (x, y) in ink, index
        for u, v in [(1, 0), (0, 1), (-1, 0), (0, -1)]:
            assert any((x + u * r, y + v * r) in ink for r in range(6, 13)), (index, u, v)

    # Outside the markers, ink must follow the expected segment to within
    # its stroke width and a small allowance for rounding the axis ends.
    for x, y in ink:
        position = (x - left) / dx
        if abs(position - round(position)) * dx <= 15:
            continue
        i = int(position)
        value = values[i] + (position - i) * (values[i + 1] - values[i])
        assert abs(y - (bottom - (value + 5) * dy)) < 8, (x, y)

    span = {x for x, _ in ink}
    for start in [left, left + 3 * dx]:
        assert all(x in span for x in range(round(start) + 1, round(start + dx)))
    middle = {x for x in span if left + dx + 15 < x < right - dx - 15}
    if estimate:
        assert pieces(middle) >= 6, 'The estimate must be dashed'
        key = {x for x, y in points[legend] if y > bottom}
        assert pieces(key) >= 2, f'Expected at least two visible legend dashes, found {pieces(key)}'
    else:
        assert not middle and not points[legend], 'Missing observations must break the line'


def main():
    files = json.loads(run('node', Path(__file__).with_suffix('.mjs')))
    grouped = b64decode(files.pop('grouped'), validate=True)
    labels = run('pdftotext', '-layout', '-', '-', data=grouped).decode()
    assert ' '.join(labels.split()).endswith('[1] North··east [2] North·east [3] North·east·'), labels
    assert set(files) == {'gap', 'conflict', 'estimate'}
    for mode, encoded in files.items():
        pdf = b64decode(encoded, validate=True)
        estimate = mode == 'estimate'
        text = run('pdftotext', '-layout', '-', '-', data=pdf).decode()
        lines = [' '.join(line.split()) for line in text.splitlines() if line.strip()]
        assert lines[:8] == ['Response time', 'Latency · ms', '10', '5', '0', '-5', '0 1 2 3 4', 'Time'], lines
        assert ('Linear interpolation' in text) == estimate
        for command in [
            ['pdftoppm', '-r', '288', '-singlefile', '-png', '-'],
            ['gs', '-q', '-dSAFER', '-dBATCH', '-dNOPAUSE', '-sDEVICE=png16m', '-r288', '-sOutputFile=-', '-'],
        ]:
            with Image.open(BytesIO(run(*command, data=pdf))) as image:
                check_ink(image, estimate)
    print('Poppler verified distinct series labels. Both renderers verified the interpolation dashes.')


if __name__ == '__main__':
    main()
