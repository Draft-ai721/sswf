"""Bounded single-sheet wrapper for House Plan Designer's MIT-licensed reader."""
import contextlib
import csv
import io
import json
import math
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

import cv2
import numpy as np
from PIL import Image

MAX_PIXELS = 6_000_000
cv2.setNumThreads(1)

def read_text(image_path):
    tesseract = shutil.which("tesseract")
    if not tesseract:
        return []
    try:
        result = subprocess.run(
            [tesseract, str(image_path), "stdout", "-l", "chi_sim+eng", "--psm", "11", "tsv"],
            capture_output=True, encoding="utf-8", timeout=7, check=True,
            env={**os.environ, "OMP_THREAD_LIMIT": "1"},
        )
    except (OSError, subprocess.SubprocessError, UnicodeError):
        return []
    marks = []
    for row in csv.DictReader(io.StringIO(result.stdout), delimiter="\t"):
        try:
            confidence = float(row["conf"])
            text = row["text"].strip()
            if confidence < 42 or not text:
                continue
            marks.append({
                "text": text[:70],
                "at": [int(row["left"]) + int(row["width"]) / 2,
                       int(row["top"]) + int(row["height"]) / 2],
                "confidence": round(confidence),
            })
        except (KeyError, TypeError, ValueError):
            continue
    return sorted(marks, key=lambda mark: -mark["confidence"])[:100]

def segment_candidates(image):
    gray = np.asarray(image.convert("L"))
    contours = cv2.Canny(gray, 45, 150)
    run = max(30, round(max(image.size) * .038))
    lines = cv2.HoughLinesP(contours, 1, np.pi / 180, 35, minLineLength=run, maxLineGap=5)
    if lines is None:
        return []
    rows = sorted(lines[:, 0], key=lambda line: -math.hypot(line[2] - line[0], line[3] - line[1]))
    return [list(map(int, row)) for row in rows[:450]]

def geometry(draft, scale):
    walls = []
    for wall in draft.get("walls", []):
        a, b = [[coordinate / scale for coordinate in wall[key]] for key in ("a", "b")]
        if math.dist(a, b) < 2:
            continue
        axis = 0 if a[1] == b[1] else 1
        lo = min(a[axis], b[axis])
        span = abs(a[axis] - b[axis])
        openings = []
        if span > 0 and (a[0] == b[0] or a[1] == b[1]):
            for item in wall.get("openings", []):
                start = (item["from"] / scale - lo) / span
                end = (item["to"] / scale - lo) / span
                if 0 <= start < end <= 1:
                    openings.append({"type": item["type"], "start": start, "end": end})
        walls.append({"a": a, "b": b, "t": wall["t"] / scale, "openings": openings[:35]})
    return walls[:180]

def read_drawing(raw):
    with Image.open(io.BytesIO(raw)) as original:
        if (original.format not in ("PNG", "JPEG") or
                original.width * original.height > MAX_PIXELS or max(original.size) > 2400):
            raise ValueError("Unsupported image dimensions or format.")
        image = original.convert("RGB")
    scale = 12000 / max(image.size)
    with TemporaryDirectory(prefix="house-drawing-") as folder:
        work = Path(folder)
        image_path = work / "drawing.png"
        image.save(image_path)
        analyzer = Path(__file__).with_name("analyze.py")
        sys.argv = [str(analyzer), str(image_path), "--scale", str(scale),
                    "--origin", "0", "0", "--out", str(work)]
        walls = []
        try:
            with (work / "reader.log").open("w", encoding="utf-8") as log:
                with contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
                    runpy.run_path(str(analyzer), run_name="__main__")
            walls = geometry(json.loads((work / "draft.json").read_text(encoding="utf-8")), scale)
        except SystemExit:
            # No qualifying thick walls. Return line candidates for the parallel-edge pass.
            pass
        return {"width": image.width, "height": image.height, "scale": scale,
                "walls": walls, "segments": segment_candidates(image) if len(walls) < 3 else [],
                "labels": read_text(image_path)}

if __name__ == "__main__":
    try:
        print(json.dumps(read_drawing(sys.stdin.buffer.read(2_500_000)), ensure_ascii=True))
    except (ValueError, OSError, Image.DecompressionBombError):
        sys.exit(2)
