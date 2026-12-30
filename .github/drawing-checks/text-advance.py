"""Compare text flow in the original and reopened SVGs with Qt's offscreen renderer."""

import json
from pathlib import Path
import subprocess

from PyQt5.QtCore import QByteArray
from PyQt5.QtGui import QGuiApplication, QImage, QPainter
from PyQt5.QtSvg import QSvgRenderer


def bounds(markup):
    renderer = QSvgRenderer(QByteArray(markup.encode()))
    if not renderer.isValid():
        raise ValueError("Invalid SVG")
    image = QImage(420, 65, QImage.Format_RGB32)
    image.fill(0xFFFFFFFF)
    painter = QPainter(image)
    renderer.render(painter)
    painter.end()
    black, red = [], []
    for y in range(image.height()):
        for x in range(image.width()):
            color = image.pixelColor(x, y)
            if max(color.red(), color.green(), color.blue()) < 120:
                black.append(x)
            elif color.red() > 200 and max(color.green(), color.blue()) < 80:
                red.append(x)
    if not red or not black:
        raise ValueError("Missing label")
    return max(black), (min(red), max(red))


def main():
    app = QGuiApplication(["text-advance", "-platform", "offscreen"])
    script = Path(__file__).with_suffix(".mjs")
    samples = json.loads(subprocess.check_output(["node", script], timeout=30))
    # Font metrics differ between engines. Compare each stage with its own controls.
    for stage in ("source", "exported"):
        measured = {key: bounds(sample[stage]) for key, sample in samples.items()}
        last_ink, right = measured["black"]
        short_ink, shifted = measured["removed"]
        if short_ink >= last_ink or shifted[0] >= right[0]:
            raise ValueError(f"Removing the middle word did not move the next label in {stage}: {measured}")
        for fill in ("none", "transparent"):
            if measured[fill] != (short_ink, right):
                raise ValueError(f"Incorrect text advance or ink for {fill} in {stage}: {measured}")
        print(f"Qt SVG matched {stage} label bounds {right} with both transparent fills")
    app.quit()


if __name__ == "__main__":
    main()
