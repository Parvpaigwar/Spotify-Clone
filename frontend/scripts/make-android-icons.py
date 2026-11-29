#!/usr/bin/env python3
"""Marrow's Android launcher icons + splash screens from the purple skull (public/icons/nocturne-512.png).

Run (needs Pillow, e.g. in a throwaway venv):  python frontend/scripts/make-android-icons.py
Writes frontend/android/app/src/main/res/: mipmap-*/ic_launcher(.png|_round.png|_foreground.png),
drawable*/splash.png, values/ic_launcher_background.xml. The skull head is cut from the full skeleton artwork so it
reads at icon size; adaptive icons keep it inside the 66% safe zone on a deep-purple background.
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
RES = ROOT / "frontend/android/app/src/main/res"
SRC = ROOT / "public/icons/nocturne-512.png"
BG_TOP, BG_BOTTOM, GLOW = (42, 19, 80), (8, 5, 13), (176, 124, 255)
BG_HEX = "#12081F"

def skull() -> Image.Image:
    art = Image.open(SRC).convert("RGBA")
    # the head sits in the upper right of the artwork: take the opaque pixels there
    box = (200, 0, 440, 215)
    head = art.crop(box)
    bbox = head.getchannel("A").point(lambda a: 255 if a > 40 else 0).getbbox()
    head = head.crop(bbox)
    side = max(head.size)
    sq = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    sq.paste(head, ((side - head.width) // 2, (side - head.height) // 2), head)
    return sq

def background(size: int, shape: str) -> Image.Image:
    bg = Image.new("RGBA", (size, size))
    d = ImageDraw.Draw(bg)
    for y in range(size):  # vertical gradient
        t = y / max(1, size - 1)
        d.line([(0, y), (size, y)], fill=tuple(int(a + (b - a) * t) for a, b in zip(BG_TOP, BG_BOTTOM)) + (255,))
    glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    r = int(size * 0.34)
    gd.ellipse([size / 2 - r, size * 0.47 - r, size / 2 + r, size * 0.47 + r], fill=GLOW + (110,))
    bg = Image.alpha_composite(bg, glow.filter(ImageFilter.GaussianBlur(size * 0.12)))
    if shape == "square":
        return bg
    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    if shape == "round":
        md.ellipse([0, 0, size - 1, size - 1], fill=255)
    else:  # legacy launcher: rounded square
        md.rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.22), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(bg, (0, 0), mask)
    return out

def place(canvas: Image.Image, art: Image.Image, frac: float, dy: float = 0.0) -> Image.Image:
    s = int(canvas.width * frac)
    a = art.resize((s, s), Image.LANCZOS)
    shadow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    sh = Image.new("RGBA", a.size, (0, 0, 0, 0))
    sh.putalpha(a.getchannel("A").point(lambda v: int(v * 0.55)))
    x, y = (canvas.width - s) // 2, int((canvas.height - s) // 2 + canvas.height * dy)
    shadow.paste(sh, (x, y + max(1, canvas.width // 40)), sh)
    canvas = Image.alpha_composite(canvas, shadow.filter(ImageFilter.GaussianBlur(max(1, canvas.width // 50))))
    canvas.alpha_composite(a, (x, y))
    return canvas

def main():
    head = skull()
    for dpi, legacy, fg in [("mdpi", 48, 108), ("hdpi", 72, 162), ("xhdpi", 96, 216), ("xxhdpi", 144, 324), ("xxxhdpi", 192, 432)]:
        d = RES / f"mipmap-{dpi}"
        place(background(legacy, "rounded"), head, 0.74, 0.01).save(d / "ic_launcher.png", optimize=True)
        place(background(legacy, "round"), head, 0.70, 0.01).save(d / "ic_launcher_round.png", optimize=True)
        # adaptive foreground: transparent, art inside the 66% safe zone (the system masks + adds the background)
        place(Image.new("RGBA", (fg, fg), (0, 0, 0, 0)), head, 0.52, 0.01).save(d / "ic_launcher_foreground.png", optimize=True)
    for p in sorted(RES.glob("drawable*/splash.png")):
        w, h = Image.open(p).size
        bg = background(max(w, h), "square").resize((w, h), Image.LANCZOS)
        art_side = int(min(w, h) * 0.36)
        canvas = place(Image.new("RGBA", (art_side, art_side), (0, 0, 0, 0)), head, 1.0)
        bg.alpha_composite(canvas, ((w - art_side) // 2, (h - art_side) // 2))
        bg.convert("RGB").save(p, optimize=True)
    (RES / "values/ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">%s</color>\n</resources>\n' % BG_HEX)
    print("icons + splash written")

if __name__ == "__main__":
    main()
