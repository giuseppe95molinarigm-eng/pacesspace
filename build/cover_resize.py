"""Re-fit the flat paperback cover (one raster image) to a new KDP cover template.
Made for: 8.25 x 11 cover, spine 0.553in  ->  8.5 x 11, 236 pages, standard color white paper,
spine 0.531in, overall 17.781 x 11.25in (KDP template PAPERBACK_8.500x11.000_236_STANDARD_WHITE).

Nothing is stretched out of proportion:
- back: the navy frame and cream card get 18pt wider by repeating one plain column of the card
  (to the right of the text, where every row is flat);
- front: the frame is widened the same way, then the card's contents (title, map, flag, author)
  are scaled uniformly by the width ratio and laid back in; corners keep the original scallops;
- spine: scaled uniformly to the new width, the cream band padded top and bottom.
Usage: python3 build/cover_resize.py old_cover.jpg out.pdf preview.png"""
import sys
import numpy as np
from PIL import Image, ImageFilter
import pymupdf

S = 300 / 72                      # px per pt
OLD_FOLD_L, OLD_FOLD_R = 603.0, 642.84          # old spine folds (pt)
NEW_W, NEW_H = 1280.266, 810.0                   # new template (pt)
NEW_FOLD_L, NEW_FOLD_R = 621.0, 659.266
EXTRA = 18.0                                     # each panel 8.25 -> 8.5in
px = lambda v: int(round(v * S))

src = Image.open(sys.argv[1]).convert('RGB')
a = np.array(src)
H = a.shape[0]

def widen(panel, col_pt):
    """Repeat one column of the panel EXTRA pt wide."""
    c = px(col_pt)
    n = px(EXTRA)
    return np.concatenate([panel[:, :c], np.repeat(panel[:, c:c + 1], n, axis=1), panel[:, c:]], axis=1)

# Back: old 0..603pt -> new 0..621pt; plain column at 539.8pt (right of the text, left of the corner scallops).
back = widen(a[:, :px(OLD_FOLD_L)], 539.8)

# Front: old 642.84..1245.84pt (panel coords 0..603). Card outer 28.66..565.36, interior 34.46..559.86.
front_old = a[:, px(OLD_FOLD_R):]
fw = widen(front_old, 300.0)                     # frame only; the middle gets replaced below
IX0, IX1, IY0, IY1 = 34.46, 559.86, 43.7, 766.6  # card interior (panel pt)
f = (IX1 - IX0 + EXTRA) / (IX1 - IX0)            # uniform scale
AY = 405.0                                       # vertical anchor (card centre)
img = Image.fromarray(front_old)
scaled = img.resize((round(img.width * f), round(img.height * f)), Image.LANCZOS)
# place scaled so that interior left edge stays put and AY stays put
ox = px(IX0) - round(px(IX0) * f)
oy = px(AY) - round(px(AY) * f)
canvas = Image.new('RGB', (fw.shape[1], fw.shape[0]))
canvas.paste(scaled, (ox, oy))
sc = np.array(canvas)
# mask: card interior (new), plus the strip where the map breaks out over the right border (Maine)
m = np.zeros(fw.shape[:2], np.float32)
m[px(IY0):px(IY1), px(IX0):px(IX1 + EXTRA)] = 1
m[px(345):px(485), px(IX1 + EXTRA):px(IX1 + EXTRA + 32)] = 1
# corners keep the original scallops: feathered circles round the card's outer corners
CX0, CX1, CY0, CY1 = 28.66, 565.36 + EXTRA, 37.9, 772.3
yy, xx = np.mgrid[0:fw.shape[0], 0:fw.shape[1]] / S
for cx, cy in ((CX0, CY0), (CX1, CY0), (CX0, CY1), (CX1, CY1)):
    d = np.hypot(xx - cx, yy - cy)
    m = np.minimum(m, np.clip((d - 36) / 8, 0, 1))
m3 = m[..., None]
front = (sc * m3 + fw * (1 - m3)).astype(np.uint8)

# Spine: old 603..642.84 -> new width, uniform scale, padded with the spine cream.
sp = src.crop((px(OLD_FOLD_L), 0, px(OLD_FOLD_R), H))
nw = px(NEW_FOLD_R) - px(NEW_FOLD_L)
k = nw / sp.width
sp2 = sp.resize((nw, round(H * k)), Image.LANCZOS)
cream = tuple(int(v) for v in np.median(np.array(sp)[:40].reshape(-1, 3), axis=0))
spine = Image.new('RGB', (nw, H), cream)
spine.paste(sp2, (0, (H - sp2.height) // 2))

out = np.concatenate([back[:, :px(NEW_FOLD_L)], np.array(spine), front], axis=1)
W = px(NEW_W)
if out.shape[1] < W:  # pad the last bleed column if rounding left it short
    out = np.concatenate([out, np.repeat(out[:, -1:], W - out.shape[1], axis=1)], axis=1)
out = Image.fromarray(out[:, :W])
out.save(sys.argv[3])
jpg = sys.argv[3].rsplit('.', 1)[0] + '.jpg'
out.save(jpg, quality=95, subsampling=0, dpi=(300, 300))

doc = pymupdf.open()
page = doc.new_page(width=NEW_W, height=NEW_H)
page.insert_image(page.rect, filename=jpg)
doc.save(sys.argv[2], deflate=True)
print(f'✓ {sys.argv[2]}: {NEW_W / 72:.3f} x {NEW_H / 72:.3f} in, image {out.width} x {out.height} px, front scale {f:.4f}')
