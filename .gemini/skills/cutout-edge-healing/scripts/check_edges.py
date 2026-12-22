#!/usr/bin/env python
"""Score the edges of cut-outs and draw a proof sheet of the worst spots.

  python check_edges.py after.png [--before before.png] [--key green|magenta|blue] [--sheet proof.png] [--spots 5]

Scores (lower is better, limits in LIMITS):
  tint      % of edge pixels still coloured like the removed background (needs --key)
  residue   pixels of the plain background colour left in notches and pockets (needs --key)
  beads     unevenness of the outline's brightness along its own direction: dots and dashes
  steps     unevenness of the contour along its own direction: stair-steps
  specks    loose bits not joined to the figure          pinholes  tiny see-through dots inside it
  padding   % of transparent pixels beside the edge whose hidden colour differs from the edge (halo once filtered)
  touches   sides of the picture the figure runs into (top, left, right): cut off, unless that is meant
Exit code 1 when a limit is broken. The numbers find damage; the sheet decides: LOOK at it.
"""
import argparse, sys, os
import cv2
import numpy as np
from scipy import ndimage as nd
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from heal_edges import KEYS, LUM, along, key_hue, read, spread
LIMITS = {"tint": 6.0, "residue": 40, "beads": 2.5, "steps": 2.5, "specks": 0, "pinholes": 0, "padding": 2.0}


def score(a, key=None):
    c, al = a[..., :3], a[..., 3]; s = max(1.0, al.shape[0] / 1000)
    # work in what the eye gets: the figure over mid grey, so hidden colour under low alpha does not count
    v = (c * al[..., None] + .5 * (1 - al[..., None])) @ LUM
    g = cv2.GaussianBlur(al, (0, 0), 1.5 * s); gx, gy = cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1)
    J = [cv2.GaussianBlur(q, (0, 0), 2.5 * s) for q in (gx * gx, gy * gy, gx * gy)]; ang = .5 * np.arctan2(2 * J[2], J[0] - J[1])
    tx, ty = -np.sin(ang).astype(np.float32), np.cos(ang).astype(np.float32); coh = np.sqrt((J[0] - J[1]) ** 2 + 4 * J[2] ** 2) / np.maximum(J[0] + J[1], 1e-7)
    inn, out = nd.distance_transform_edt(al > .5), nd.distance_transform_edt(al <= .5)
    band = (inn + out < 3.5 * s); line = band & (coh > .97)
    rough = np.abs(v - along(v, tx, ty, 5 * s)) * line; stair = np.abs(al - along(al, tx, ty, 5 * s)) * line; n = max(1, line.sum())
    r = {"tint": None, "residue": None, "beads": 100 * float((rough * (inn > 0)).sum()) / max(1, (line & (inn > 0)).sum()), "steps": 100 * float(stair.sum()) / n}
    heat = rough + stair * .7
    if key:
        # hue leaning toward the key, compared with the clean paint deeper inside
        trust = ((inn > 4.5 * s) & (al > .99)).astype(np.float32); base = spread(c, trust, 2 * s); K = np.array(KEYS[key], np.float32); K = K - K @ LUM; K /= np.linalg.norm(K)
        L, Li = c @ LUM, base @ LUM; zone = (al > .3) & (inn < 4 * s); lean = ((c - L[..., None]) - (base - Li[..., None]) * np.clip(L / np.maximum(Li, .04), .15, 1.2)[..., None]) @ K
        lean = np.clip(lean, 0, None) * zone; r["tint"] = 100 * float((lean > .06).sum()) / max(1, zone.sum()); heat = heat + lean
        left = (al > .35) & (key_hue(c, key) > .6) & (c.max(-1) > .25) & (inn < 14 * s); r["residue"] = int(left.sum()); heat = heat + left * 1.0
    lab, k = nd.label(al > .1, np.ones((3, 3))); sz = nd.sum(al > .1, lab, range(1, k + 1)) if k else np.zeros(1); r["specks"] = int((sz < 60 * s * s).sum())
    lab, k = nd.label(al < .9); sz = nd.sum(al < .9, lab, range(1, k + 1)) if k else np.zeros(1); r["pinholes"] = int((sz < 8 * s * s).sum())
    ring = (al < .02) & (out > 0) & (out < 3); ix = nd.distance_transform_edt(al < .5, return_distances=False, return_indices=True)
    r["padding"] = 100 * float((np.abs(c - c[ix[0], ix[1]]).max(-1)[ring] > .35).mean()) if ring.any() else 0.0
    r["touches"] = [n for n, e in (("top", al[0]), ("left", al[:-20, 0]), ("right", al[:-20, -1])) if (e > .5).sum() > 3]
    return r, heat


def over(a, bg):
    return a[..., :3] * a[..., 3:] + np.array(bg, np.float32) / 255 * (1 - a[..., 3:])


def text(im, t, x, y): 
    for col, w in ((0, 0, 0), 4), ((255, 255, 255), 1): cv2.putText(im, t, (x, y), cv2.FONT_HERSHEY_SIMPLEX, .55, col, w, cv2.LINE_AA)


def sheet(path, a, b, heat, spots, bgs):
    """One row per worst spot. Same place before (left) and after (right), on every background."""
    h, w = heat.shape; win = max(48, h // 18); acc = cv2.blur(heat, (win, win)); rows = []; cell = 300
    for i in range(spots):
        y, x = np.unravel_index(np.argmax(acc), acc.shape); acc[max(0, y - win):y + win, max(0, x - win):x + win] = 0
        y0, x0 = int(np.clip(y - win // 2, 0, h - win)), int(np.clip(x - win // 2, 0, w - win)); cells = []
        for name, im in (("before", b), ("after", a)):
            if im is None: continue
            sy, sx = im.shape[0] / h, im.shape[1] / w
            p = im[int(y0 * sy):int((y0 + win) * sy), int(x0 * sx):int((x0 + win) * sx)]
            for bg in bgs:
                q = (np.clip(cv2.resize(over(p, bg), (cell, cell), interpolation=cv2.INTER_NEAREST), 0, 1) * 255).astype(np.uint8)[..., ::-1].copy(); text(q, f"{name} {x0},{y0}", 8, 20); cells.append(q)
        rows.append(np.hstack(cells))
    cv2.imencode(".png", np.vstack(rows))[1].tofile(path)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("after"); ap.add_argument("--before"); ap.add_argument("--key", choices=KEYS); ap.add_argument("--sheet"); ap.add_argument("--spots", type=int, default=5)
    q = ap.parse_args(); a = read(q.after); b = read(q.before) if q.before else None; ra, ha = score(a, q.key); rb, hb = score(b, q.key) if b is not None else (None, None)
    bad = [k for k, v in LIMITS.items() if ra[k] is not None and ra[k] > v]; f = lambda v: "-" if v is None else f"{v:.2f}" if isinstance(v, float) else str(v)
    print(f"{'':10}{'before':>10}{'after':>10}{'limit':>8}")
    for k in ra: print(f"{k:10}{f(rb[k]) if rb else '-':>10}{f(ra[k]):>10}{LIMITS.get(k, ''):>8}{'  FAIL' if k in bad else ''}")
    if q.sheet:
        heat = ha if hb is None else cv2.resize(hb, ha.shape[::-1]); sheet(q.sheet, a, b, heat, q.spots, [(20, 14, 26), (150, 30, 20), (240, 236, 228)]); print("sheet", q.sheet)
    sys.exit(1 if bad else 0)
