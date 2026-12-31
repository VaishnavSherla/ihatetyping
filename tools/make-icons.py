from PIL import Image, ImageDraw, ImageFont
import os
out = os.path.join(os.path.dirname(__file__), "..", "src", "icons")
def icon(size, scale=1.0, radius=112):
    S = 1024; im = Image.new("RGBA", (S, S), (0, 0, 0, 0)); d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, S, S], radius * 2, fill="#d92d20")
    T = lambda v: int(512 + (v - 256) * 2 * scale); w = int(36 * scale)
    for x1, y1, x2, y2 in [(112,216,112,296),(176,160,176,352),(240,208,240,304),(312,208,408,208),(312,272,408,272),(312,336,368,336)]:
        d.line([T(x1), T(y1), T(x2), T(y2)], fill="white", width=w * 2)
        for x, y in [(x1, y1), (x2, y2)]: d.ellipse([T(x)-w, T(y)-w, T(x)+w, T(y)+w], fill="white")
    return im.resize((size, size), Image.LANCZOS)
icon(192).save(f"{out}/icon-192.png"); icon(512).save(f"{out}/icon-512.png"); icon(512, 0.78, 0).save(f"{out}/maskable-512.png")
og = Image.new("RGB", (1200, 630), "#0c0c0e"); d = ImageDraw.Draw(og)
og.paste(icon(160), (80, 90), icon(160))
def font(n, b=False):
    names = [
        f"C:/Windows/Fonts/{'segoeuib' if b else 'segoeui'}.ttf",
        f"/usr/share/fonts/truetype/dejavu/DejaVuSans{'-Bold' if b else ''}.ttf",
        f"/System/Library/Fonts/Supplemental/{'Arial Bold' if b else 'Arial'}.ttf",
    ]
    for path in names:
        if os.path.exists(path): return ImageFont.truetype(path, n)
    return ImageFont.load_default()
d.text((80, 300), "Speech to Text", font=font(84, True), fill="white")
d.text((80, 430), "Free voice to text and audio to text", font=font(40), fill="white")
d.text((80, 505), "Hindi, English and more. Works offline on your device.", font=font(34), fill="#a1a1aa")
og.save(f"{out}/og.png")
