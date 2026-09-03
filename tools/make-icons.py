"""Generate PNG app icons for Tracer (matches icons/icon.svg).
Run:  python tools/make-icons.py
Needs Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
OUT.mkdir(exist_ok=True)

INK = (11, 12, 15, 255)
INK_HI = (27, 28, 34, 255)
PAPER = (242, 239, 232, 255)
LAMP = (245, 196, 81, 255)
LAMP_DARK = (201, 150, 47, 255)
KNOB_RING = (23, 17, 4, 255)


def draw_icon(size: int, maskable: bool) -> Image.Image:
    S = 4  # supersample
    W = size * S
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    radius = 0 if maskable else int(W * 112 / 512)
    d.rounded_rectangle([0, 0, W - 1, W - 1], radius=radius, fill=INK)

    # Soft lift toward the top
    lift = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    ImageDraw.Draw(lift).ellipse([-W * 0.3, -W * 0.5, W * 1.3, W * 0.9], fill=INK_HI)
    lift = lift.filter(ImageFilter.GaussianBlur(W * 0.18))
    mask = Image.new("L", (W, W), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, W - 1, W - 1], radius=radius, fill=255)
    img = Image.composite(Image.alpha_composite(img, lift), img, mask)

    # Lamp glow
    glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    gr = W * 0.30
    ImageDraw.Draw(glow).ellipse([W / 2 - gr, W / 2 - gr, W / 2 + gr, W / 2 + gr], fill=(245, 196, 81, 150))
    glow = glow.filter(ImageFilter.GaussianBlur(W * 0.12))
    img = Image.alpha_composite(img, glow)
    d = ImageDraw.Draw(img)

    k = 0.80 if maskable else 1.0  # maskable safe zone

    def P(x, y):
        return (W / 2 + (x - 256) * (W / 512) * k, W / 2 + (y - 256) * (W / 512) * k)

    sw = int(14 * W / 512 * k)
    corners = [
        [P(132, 190), P(132, 132), P(190, 132)],
        [P(380, 190), P(380, 132), P(322, 132)],
        [P(132, 322), P(132, 380), P(190, 380)],
        [P(380, 322), P(380, 380), P(322, 380)],
    ]
    for pts in corners:
        d.line(pts, fill=PAPER, width=sw, joint="curve")
        for p in (pts[0], pts[-1]):
            d.ellipse([p[0] - sw / 2, p[1] - sw / 2, p[0] + sw / 2, p[1] + sw / 2], fill=PAPER)

    cw = int(8 * W / 512 * k)
    faint = (242, 239, 232, 115)
    for a, b in [((256, 150), (256, 202)), ((256, 310), (256, 362)), ((150, 256), (202, 256)), ((310, 256), (362, 256))]:
        d.line([P(*a), P(*b)], fill=faint, width=cw)

    # Knob
    r = 46 * W / 512 * k
    cx, cy = W / 2, W / 2
    ring = int(10 * W / 512 * k)
    d.ellipse([cx - r - ring / 2, cy - r - ring / 2, cx + r + ring / 2, cy + r + ring / 2], fill=KNOB_RING)
    knob = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    kd = ImageDraw.Draw(knob)
    steps = 40
    for i in range(steps):
        t = i / (steps - 1)
        if t < 0.6:
            u = t / 0.6
            col = tuple(int((255, 242, 201)[c] * (1 - u) + LAMP[c] * u) for c in range(3))
        else:
            u = (t - 0.6) / 0.4
            col = tuple(int(LAMP[c] * (1 - u) + LAMP_DARK[c] * u) for c in range(3))
        y0 = cy - r + (2 * r) * t
        kd.rectangle([cx - r, y0, cx + r, y0 + (2 * r) / steps + 1], fill=col + (255,))
    km = Image.new("L", (W, W), 0)
    ImageDraw.Draw(km).ellipse([cx - r, cy - r, cx + r, cy + r], fill=255)
    img.paste(knob, (0, 0), km)

    return img.resize((size, size), Image.LANCZOS)


for size in (192, 512):
    draw_icon(size, False).save(OUT / f"icon-{size}.png", optimize=True)
    draw_icon(size, True).save(OUT / f"maskable-{size}.png", optimize=True)
draw_icon(180, False).save(OUT / "apple-touch-icon.png", optimize=True)
print("icons written to", OUT)
