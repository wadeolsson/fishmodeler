"""Draw a synthetic side-profile fish for testing the pipeline without a photo.

    python samples/make_sample_fish.py            # transparent PNG + photo-ish JPG
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

W, H = 1200, 720
OUT = Path(__file__).parent


def draw_fish() -> Image.Image:
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    body = (200, 210, 1000, 520)  # head at left
    d.ellipse(body, fill=(96, 138, 176, 255))

    # caudal fin (right), dorsal (top), anal (bottom), pectoral (side)
    d.polygon([(995, 365), (1160, 250), (1120, 365), (1160, 480)], fill=(78, 116, 152, 255))
    d.polygon([(480, 232), (700, 120), (820, 250)], fill=(70, 106, 142, 255))
    d.polygon([(520, 500), (640, 600), (720, 495)], fill=(70, 106, 142, 255))
    d.polygon([(430, 390), (560, 470), (450, 440)], fill=(60, 96, 132, 255))

    # belly, dorsal shading and stripes so the texture has visible structure
    d.ellipse((240, 380, 960, 520), fill=(196, 206, 214, 255))
    d.ellipse((240, 215, 960, 330), fill=(58, 92, 128, 255))
    for i in range(7):
        x = 320 + i * 95
        d.line([(x, 250), (x - 30, 470)], fill=(44, 72, 104, 220), width=14)

    d.ellipse((268, 300, 316, 348), fill=(248, 248, 244, 255))
    d.ellipse((280, 312, 304, 336), fill=(20, 20, 24, 255))
    d.arc((190, 330, 300, 420), 250, 20, fill=(40, 60, 80, 255), width=6)

    alpha = img.split()[3].filter(ImageFilter.GaussianBlur(0.6))
    img.putalpha(alpha)
    return img


def photo_version(fish: Image.Image) -> Image.Image:
    bg = Image.new("RGB", (W, H), (34, 78, 96))
    d = ImageDraw.Draw(bg)
    for i in range(H):
        t = i / H
        d.line([(0, i), (W, i)], fill=(int(24 + 40 * t), int(64 + 46 * t), int(88 + 30 * t)))
    for i in range(160):
        x = (i * 97) % W
        y = (i * 211) % H
        r = 2 + (i % 5)
        d.ellipse((x, y, x + r, y + r), fill=(90, 130, 150))
    bg = bg.filter(ImageFilter.GaussianBlur(3))
    bg.paste(fish, (0, 0), fish)
    return bg


def main() -> None:
    fish = draw_fish()
    fish.save(OUT / "sample_fish_alpha.png")
    photo_version(fish).save(OUT / "sample_fish_photo.jpg", quality=92)

    # a rotated, off-centre copy for testing crop + largest-component handling
    tilted = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    tilted.paste(fish.rotate(-6, resample=Image.BICUBIC, expand=False), (0, 0))
    d = ImageDraw.Draw(tilted)
    d.ellipse((60, 60, 150, 130), fill=(140, 90, 60, 255))  # distractor blob
    tilted.save(OUT / "sample_fish_messy.png")
    print("wrote", ", ".join(p.name for p in sorted(OUT.glob("sample_fish*"))))


if __name__ == "__main__":
    main()
