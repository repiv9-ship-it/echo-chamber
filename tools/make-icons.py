"""Draws every app icon from one shape (the gold hexagon of the sidebar). Needs Pillow. Usage: python tools/make-icons.py

favicon.svg / favicon.ico   browser tab: thicker lines, readable at 16 px
apple-touch-icon.png        iPhone home screen: full square, iOS rounds the corners itself (transparency would turn black)
icon-192 / icon-512.png     Android, notifications: rounded tile
icon-maskable-512.png       Android adaptive icon: full square, logo inside the safe circle
badge-72.png                Android status bar: white on transparent
"""
import math
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent / 'apps/web/public'
S = 4  # drawn 4x larger, then reduced: smooth edges


def hexagon(n, r):
    return [(n / 2 + r * n * math.sin(math.radians(60 * k)), n / 2 - r * n * math.cos(math.radians(60 * k))) for k in range(6)]


def mark(n, ring, width, core):
    """White-on-black mask of the logo: a rounded hexagon ring and a solid core."""
    m = Image.new('L', (n, n), 0)
    d = ImageDraw.Draw(m)
    w = width * n
    def soft(points, rad):
        d.polygon(points, fill=255)
        for i, p in enumerate(points):
            d.line([p, points[(i + 1) % 6]], fill=255, width=round(rad * 2))
            d.ellipse([p[0] - rad, p[1] - rad, p[0] + rad, p[1] + rad], fill=255)
    soft(hexagon(n, ring - width / 2), w / 2)
    d.polygon(hexagon(n, ring - width / 2 - width / math.sqrt(3) * 1.0), fill=0)
    soft(hexagon(n, core - 0.02), 0.02 * n)
    return m


def blend(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def vertical(n, top, bottom):
    g = Image.new('RGB', (1, n))
    for y in range(n):
        g.putpixel((0, y), blend(top, bottom, y / (n - 1)))
    return g.resize((n, n))


def tile(size, scale=1.0, rounded=False):
    n = size * S
    img = vertical(n, (32, 29, 20), (9, 10, 12))
    m = mark(n, 0.335 * scale, 0.062 * scale, 0.135 * scale)
    glow = m.filter(ImageFilter.GaussianBlur(n * 0.045)).point(lambda v: v * 0.38)
    img.paste((245, 197, 66), (0, 0), glow)
    img.paste(vertical(n, (255, 221, 120), (226, 166, 38)), (0, 0), m)
    img = img.convert('RGBA')
    if rounded:
        a = Image.new('L', (n, n), 0)
        ImageDraw.Draw(a).rounded_rectangle([0, 0, n - 1, n - 1], n * 0.225, fill=255)
        img.putalpha(a)
    return img.resize((size, size), Image.LANCZOS)


tile(180).convert('RGB').save(OUT / 'apple-touch-icon.png', optimize=True)
tile(192, rounded=True).save(OUT / 'icon-192.png', optimize=True)
tile(512, rounded=True).save(OUT / 'icon-512.png', optimize=True)
tile(512, scale=0.86).convert('RGB').save(OUT / 'icon-maskable-512.png', optimize=True)

n = 72 * S
white = Image.new('RGBA', (n, n), (255, 255, 255, 0))
white.putalpha(mark(n, 0.46, 0.1, 0.17))
white.resize((72, 72), Image.LANCZOS).save(OUT / 'badge-72.png', optimize=True)


def small(size):
    k = size * 8
    img = Image.new('RGBA', (k, k), (16, 16, 18, 255))
    img.paste((245, 197, 66, 255), (0, 0), mark(k, 0.42, 0.105, 0.17))
    a = Image.new('L', (k, k), 0)
    ImageDraw.Draw(a).rounded_rectangle([0, 0, k - 1, k - 1], k * 0.22, fill=255)
    img.putalpha(ImageChops.multiply(img.getchannel('A'), a))
    return img.resize((size, size), Image.LANCZOS)


small(48).save(OUT / 'favicon.ico', sizes=[(16, 16), (32, 32), (48, 48)], append_images=[small(16), small(32)])
pts = lambda r: ' '.join(f'{x:.2f},{y:.2f}' for x, y in hexagon(32, r))
(OUT / 'favicon.svg').write_text(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#101012"/>'
    f'<g stroke="#f5c542" stroke-linejoin="round"><polygon points="{pts(0.3675)}" fill="none" stroke-width="3.3"/>'
    f'<polygon points="{pts(0.15)}" fill="#f5c542" stroke-width="1.2"/></g></svg>\n', encoding='utf-8')
print('icons written to', OUT)
