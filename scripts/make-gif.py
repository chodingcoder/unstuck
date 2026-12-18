# Joins the frames rendered by make-demo.js into one gif. Needs Pillow: pip install pillow
# Usage: python make-gif.py <folder with f0000.png ... and frames.json> <out.gif>
import json
import sys
from pathlib import Path

from PIL import Image

folder, out = Path(sys.argv[1]), Path(sys.argv[2])
durations = json.loads((folder / "frames.json").read_text())["durations"]
frames = [Image.open(p).convert("RGB") for p in sorted(folder.glob("f*.png"))]
if len(frames) != len(durations):
    sys.exit(f"{len(frames)} frames but {len(durations)} durations")

# Every frame stays on screen for seconds, so each gets its own 256 colours.
# The octree method keeps small areas of a strong colour (the pink marks), which median cut merges into the reds.
indexed = [f.quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE) for f in frames]
indexed[0].save(out, save_all=True, append_images=indexed[1:], duration=durations, loop=0, optimize=False, disposal=1)
print(f"{out.name}: {len(indexed)} frames, {indexed[0].width}x{indexed[0].height}, {out.stat().st_size // 1024} KB")
