"""Checks exported files (SVG / PNG / zip) for correct real-world size.
Usage:  python verify_exports.py <folder with exported files>"""
import re, struct, sys, zipfile
from pathlib import Path
from PIL import Image
d = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent / "out")
for svg in d.glob("*.svg"):
    s = svg.read_text()
    w = float(re.search(r'width="([\d.]+)mm"', s)[1]); h = float(re.search(r'height="([\d.]+)mm"', s)[1])
    print(f"{svg.name}: {w} x {h} mm, colors {sorted(set(re.findall(r'#[0-9A-F]{6}', s)))}")
for png in d.glob("*.png"):
    im = Image.open(png); dpi = im.info.get("dpi", (0, 0))
    print(f"{png.name}: mode {im.mode}, {im.size[0]}x{im.size[1]} px @ {dpi[0]:.2f} dpi = "
          f"{im.size[0]/dpi[0]*25.4:.2f} x {im.size[1]/dpi[1]*25.4:.2f} mm")
for z in d.glob("*.zip"):
    zf = zipfile.ZipFile(z); print(f"{z.name}: ok={zf.testzip() is None} files={zf.namelist()}")
