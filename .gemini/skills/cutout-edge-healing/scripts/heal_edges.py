#!/usr/bin/env python
"""Heal the edges of a cut-out: rebuild colour, outline and alpha that background removal damaged.

  python heal_edges.py raw.png out.png --key auto            raw picture on a flat green / magenta / blue background (best)
  python heal_edges.py cutout.png out.png --key magenta     an already cut RGBA picture (raw one gone); --key = the colour that was removed, leave it away if unknown

Options
  --height N      height of the finished picture (after --trim). Resizing happens here, once, in premultiplied colour (default: keep the size)
  --band PX       how deep, in source pixels, the edge colour is distrusted (default 3)
  --line 0..1     how much a broken outline is smoothed along its own direction (default 0.8, 0 = off)
  --trim          crop empty space at the left, right and top (the bottom stays, figures stand on it)
  --islands PX    remove loose specks smaller than this many source pixels (default 60)
Never overwrites its input. Straight-alpha PNG, colour bled outward under the transparent part.
"""
import argparse, os, sys
import cv2
import numpy as np
from scipy import ndimage as nd

KEYS = {"green": (0, 1, 0), "magenta": (1, 0, 1), "blue": (0, 0, 1)}
LUM = np.array([.299, .587, .114], np.float32)


def read(p):
    a = cv2.imdecode(np.fromfile(p, np.uint8), cv2.IMREAD_UNCHANGED)
    if a is None: sys.exit(f"cannot read {p}")
    a = a.astype(np.float32) / (65535 if a.dtype == np.uint16 else 255)
    if a.ndim == 2: a = np.dstack([a] * 3)
    return np.dstack([a[..., 2::-1], a[..., 3:]]) if a.shape[2] == 4 else a[..., ::-1].copy()


def write(p, rgba):
    v = (np.clip(rgba, 0, 1) * 255 + .5).astype(np.uint8)
    ok, b = cv2.imencode(".png", np.dstack([v[..., 2::-1], v[..., 3]]))
    os.makedirs(os.path.dirname(os.path.abspath(p)), exist_ok=True); b.tofile(p)


def key_amount(rgb, key):
    """How much background colour a pixel holds: the key's channels above the others."""
    on = [i for i in range(3) if KEYS[key][i]]; off = [i for i in range(3) if not KEYS[key][i]]
    return rgb[..., on].min(-1) - rgb[..., off].max(-1)


def key_hue(rgb, key):
    """1 = exactly the key's hue at any brightness, 0 = no part of it."""
    return np.clip(key_amount(rgb, key), 0, 1) / np.maximum(rgb.max(-1), .08)


def border(rgb):
    # the bottom edge is left out: figures often run off it
    return np.concatenate([rgb[:5].reshape(-1, 3), rgb[:-20, :5].reshape(-1, 3), rgb[:-20, -5:].reshape(-1, 3)])


def pick_key(rgb):
    b = np.median(border(rgb), 0); k = max(KEYS, key=lambda n: key_amount(b[None], n)[0])
    if key_amount(b[None], k)[0] < .5: sys.exit(f"the border is not a flat green, magenta or blue: {b}. Give a raw picture on a flat key colour, or an RGBA cut-out.")
    return k


def matte(rgb, key):
    """Coverage 0..1 from the flat key, plus the colour with the background taken out again."""
    bg = np.median(border(rgb), 0); amt = np.clip(key_amount(rgb, key) / key_amount(bg[None], key)[0], 0, 1)
    al = 1 - np.clip((amt - .05) / .88, 0, 1)
    # Inside the figure a green gem or pink cloth is paint, not a hole: only near real background may alpha drop.
    # The narrow notch where two strands meet never shows pure background, so strongly tinted pixels are allowed further away.
    d = nd.distance_transform_edt(amt <= .62); hue = key_hue(rgb, key)
    al = np.where((d > np.where(amt > .22, 12, 4)) & ~((amt > .22) & (hue > .55)), 1, al)
    # a pocket too small to reach pure background: as see-through as its strongest pixel says
    pocket = (amt > .22) & (hue > .55); peak = cv2.dilate(np.where(pocket, amt, 0).astype(np.float32), np.ones((5, 5)))
    al = np.where(pocket, np.minimum(al, 1 - np.clip((amt / np.maximum(peak, .3) - .15) / .7, 0, 1)), al)
    m = np.maximum(al, .05)[..., None]
    return al.astype(np.float32), np.clip((rgb - bg * (1 - m)) / m, 0, 1).astype(np.float32)


def clean_matte(al, islands):
    """Drop loose specks and close pin holes. Real openings (between hair, inside a guard) are far bigger."""
    lab, n = nd.label(al > .3, np.ones((3, 3)))
    if n:
        sz = nd.sum(al > .3, lab, range(1, n + 1)); keep = np.isin(lab, np.where(sz >= islands)[0] + 1)
        al = np.where(nd.binary_dilation(keep, iterations=2), al, 0)
    lab, n = nd.label(al < .97)
    if n:
        ix = range(1, n + 1); sz = nd.sum(al < .97, lab, ix); lo = nd.minimum(al, lab, ix); touch = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]])))
        # small, enclosed and never fully open: damage, not design
        hole = [i for i, s, l in zip(ix, sz, lo) if i not in touch and s <= 12 and l > .02]
        al = np.where(np.isin(lab, hole), 1, al)
    return al.astype(np.float32)


def spread(rgb, w, sigma):
    """Colour carried outward from trusted pixels: near ones win, blurred enough not to leave streaks."""
    out, need = np.zeros_like(rgb), np.ones(w.shape, np.float32)
    for s in (sigma, sigma * 2.5, sigma * 6):
        ww = cv2.GaussianBlur(w, (0, 0), s); c = cv2.GaussianBlur(rgb * w[..., None], (0, 0), s) / np.maximum(ww, 1e-5)[..., None]
        t = need * np.clip(ww / .06, 0, 1); out += c * t[..., None]; need -= t
    ix = nd.distance_transform_edt(w < .5, return_distances=False, return_indices=True) if (w > .5).any() else None
    return out + (rgb[ix[0], ix[1]] if ix is not None else rgb) * need[..., None]


def along(img, tx, ty, reach):
    """Average along the line direction (line integral convolution): beads merge, the line stays as thin as it was."""
    h, w = tx.shape; gy, gx = np.mgrid[0:h, 0:w].astype(np.float32); acc, tot = img.copy(), 1.0
    n = max(1, int(round(reach)))
    for sgn in (1, -1):
        x, y, dx, dy = gx.copy(), gy.copy(), tx * sgn, ty * sgn
        for i in range(1, n + 1):
            x += dx; y += dy; g = float(np.exp(-.5 * (i / (reach * .5)) ** 2))
            acc = acc + cv2.remap(img, x, y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) * g; tot += g
            nx, ny = (cv2.remap(t, x, y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) for t in (tx, ty))
            f = np.where(nx * dx + ny * dy < 0, -1, 1).astype(np.float32); dx, dy = nx * f, ny * f   # keep walking the same way
    return acc / tot


def heal(rgb, al, key=None, height=None, band=3.0, line=.8):
    h, w = al.shape; k = (height / h) if height else 1.0
    # 1. which pixels still have their own colour? opaque ones deeper than the band where background colour bled in
    pad = 8; P = lambda v: cv2.copyMakeBorder(v, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
    rgb, al = P(rgb), P(al)                                                 # art that runs off the picture has no edge there
    dist = nd.distance_transform_edt(al > .5).astype(np.float32)
    trust = ((dist > band) & (al > .99)).astype(np.float32)
    thin = np.clip(1 - cv2.GaussianBlur(trust, (0, 0), band * 1.5) / .05, 0, 1)      # strands with no safe middle keep their own colour
    inner = spread(rgb, trust, band * .8)
    # 2. take the key's tint out of the band. JPEG-style pictures store colour at half size, so the background's hue leaks 2-3 px
    #    into the paint while brightness stays sharp. Remove only the part of the hue that leans toward the key, measured
    #    against the clean paint deeper inside; everything else in the pixel is kept.
    L, Li = rgb @ LUM, inner @ LUM; near = np.clip((band + 1.4 - dist) / 1.4, 0, 1); c = rgb; ratio = L / np.maximum(Li, .04)
    if key:
        K = np.array(KEYS[key], np.float32); K = K - K @ LUM; K /= np.linalg.norm(K)
        lean = ((c - L[..., None]) - (inner - Li[..., None]) * np.clip(ratio, .15, 1.2)[..., None]) @ K
        c = np.clip(c - (np.clip(lean - .008, 0, None) * near * (1 - .25 * thin))[..., None] * K, 0, 1)
    # 3. dark ink: its brightness is right, its hue is not. Give it the hue of the paint beside it, never dead black beside colour
    ink = np.clip((.80 - ratio) / .25, 0, 1) * near * (1 - thin)
    grey = np.maximum(L, .16 * Li)[..., None]; hue = inner * (grey[..., 0] / np.maximum(Li, .04))[..., None]
    c = c * (1 - ink[..., None]) + np.clip(hue, 0, 1) * ink[..., None]
    # pixels the background mostly covered hold no usable colour: continue the nearest edge colour outward instead
    solid = (al > .80).astype(np.float32)
    ix = nd.distance_transform_edt(solid < .5, return_distances=False, return_indices=True); out = cv2.GaussianBlur(c[ix[0], ix[1]], (0, 0), .7)
    t = np.clip((al - .55) / .35, 0, 1)[..., None]; c = c * t + out * (1 - t)
    # 4. one resize, colour already continued past the edge so nothing foreign is mixed in; cubic, not Lanczos (rings beside ink)
    H, W = c.shape[:2]
    if abs(k - 1) > 1e-3:
        sz = (round(W * k), round(H * k)); f = cv2.INTER_CUBIC if k > 1 else cv2.INTER_AREA
        lo, hi = cv2.erode(c, np.ones((3, 3))), cv2.dilate(c, np.ones((3, 3)))
        c = cv2.resize(c, sz, interpolation=f)
        if k > 1: c = np.clip(c, cv2.resize(lo, sz), cv2.resize(hi, sz))
        al, thin = np.clip(cv2.resize(al, sz, interpolation=f), 0, 1), cv2.resize(thin, sz)
    # 5. smooth contour: steps go, width of the soft edge returns to about one final pixel, fine hair stays soft
    s = max(k, 1.0)
    if line > 0:
        g = cv2.GaussianBlur(al, (0, 0), 1.1 * s); gx, gy = cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1)
        J = [cv2.GaussianBlur(v, (0, 0), 1.6 * s) for v in (gx * gx, gy * gy, gx * gy)]
        ang = .5 * np.arctan2(2 * J[2], J[0] - J[1]); tx, ty = -np.sin(ang).astype(np.float32), np.cos(ang).astype(np.float32)
        coh = np.sqrt((J[0] - J[1]) ** 2 + 4 * J[2] ** 2) / np.maximum(J[0] + J[1], 1e-7)          # 1 on a clean line, 0 at a corner or tip
        d = nd.distance_transform_edt(al > .5) + nd.distance_transform_edt(al <= .5)
        m = (np.clip((coh - .75) / .2, 0, 1) * np.clip((3.4 * s - d) / s, 0, 1) * line).astype(np.float32)
        m = cv2.GaussianBlur(m, (0, 0), .6 * s) * (1 - .6 * thin)
        c = c * (1 - m[..., None]) + along(c, tx, ty, 3.0 * s) * m[..., None]
        al = al * (1 - m) + along(al, tx, ty, 3.0 * s) * m
    if s > 1.05:
        gain = 1 + (s - 1) * .9; sharp = np.clip((al - .5) * gain + .5, 0, 1); al = sharp * (1 - thin) + al * thin
    al = np.where(al < 1.5 / 255, 0, np.where(al > 253 / 255, 1, al))
    p = int(round(pad * k)); H, W = (round(h * k), round(w * k)); c, al = c[p:p + H, p:p + W], al[p:p + H, p:p + W]
    # 6. under fully transparent pixels: the edge colour again, for mipmaps and bilinear sampling
    ix = nd.distance_transform_edt(al < .02, return_distances=False, return_indices=True)
    return np.dstack([np.where(al[..., None] < .02, c[ix[0], ix[1]], c), al])


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src"); ap.add_argument("out"); ap.add_argument("--key", choices=["auto", *KEYS]); ap.add_argument("--height", type=int)
    ap.add_argument("--band", type=float, default=3.0); ap.add_argument("--line", type=float, default=.8); ap.add_argument("--islands", type=int, default=60); ap.add_argument("--trim", action="store_true")
    q = ap.parse_args()
    if os.path.abspath(q.src) == os.path.abspath(q.out): sys.exit("write to a new file, keep the original")
    a = read(q.src)
    cut_already = a.shape[2] == 4 and a[..., 3].min() < .5
    if cut_already:
        if q.key == "auto": sys.exit("already cut out: name the old background, --key green / magenta / blue, or leave --key away")
        key, rgb, al = q.key, a[..., :3], a[..., 3]
    elif q.key:
        key = pick_key(a[..., :3]) if q.key == "auto" else q.key; al, rgb = matte(a[..., :3], key)
    else: sys.exit("no transparency in this picture: pass --key auto")
    al = clean_matte(al, q.islands)
    if q.trim:
        v = al > .03; xs, ys = np.where(v.any(0))[0], np.where(v.any(1))[0]; cut = np.s_[max(0, ys[0] - 6):, max(0, xs[0] - 6):xs[-1] + 7]
        rgb, al = rgb[cut], al[cut]
    r = heal(rgb, al, key, q.height, q.band, q.line)
    write(q.out, r); print(f"healed {os.path.basename(q.src)} key={key} -> {r.shape[1]}x{r.shape[0]} {q.out}")
