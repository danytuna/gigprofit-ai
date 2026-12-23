"""Render entirely synthetic images for isolated vision acceptance tests.
Requires Pillow and a normal sans-serif font (set FONT_PATH if needed).
No screenshots, account information, map data, or private addresses.
"""
from pathlib import Path
import os
from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent
FONT = os.environ.get("FONT_PATH", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")

def font(size):
    return ImageFont.truetype(FONT, size)

def render(name, explicit=False, not_order=False):
    im = Image.new("RGB", (720, 1000), "#f5f5f8")
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((35, 35, 685, 965), radius=30, fill="white")
    d.text((70, 75), "SYNTHETIC TEST SCREEN", fill="#555566", font=font(24))
    if not_order:
        d.text((70, 180), "Weekly earnings summary", fill="#141414", font=font(36))
        d.text((70, 275), "$125.00 completed", fill="#222222", font=font(40))
        d.text((70, 380), "No active offer", fill="#555555", font=font(32))
    else:
        d.text((70, 150), "Lyft | New ride offer", fill="#141414", font=font(42))
        d.text((70, 245), "$12.00", fill="#111111", font=font(82))
        d.text((70, 360), "Estimated $30/hr", fill="#555555", font=font(28))
        d.line((70, 420, 650, 420), fill="#cccccc", width=2)
        d.text((70, 455), "Pickup: 2 mi, 5 min", fill="#111111", font=font(36))
        d.text((70, 525), "Ride: 4 mi, 12 min", fill="#111111", font=font(36))
        if explicit:
            d.text((70, 605), "Total trip: 7 mi, 20 min", fill="#111111", font=font(36))
        d.rounded_rectangle((70, 775, 650, 875), radius=24, fill="#5e27b8")
        d.text((245, 800), "Accept", fill="#ffffff", font=font(38))
    im.save(OUT / name)

render("lyft-legs.png")
render("lyft-explicit-total.png", explicit=True)
render("not-an-order.png", not_order=True)
