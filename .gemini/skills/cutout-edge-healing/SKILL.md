---
name: cutout-edge-healing
description: Heal the damaged edges of a cut-out 2D picture after background removal - dotted or broken outlines, green / magenta / blue fringe, olive or purple ink lines, stair-steps, white or dark halos, leftover specks and pin holes - and prove it with scores and a zoomed proof sheet. Use for every character, portrait, weapon, icon or prop cut from a flat-colour (chroma) picture before it goes into a game, and whenever someone says fringe, halo, jagged, dirty edge, damaged pixels, healing pixels, defringe, despill or bad background removal.
---

# Cut-out edge healing

> **With MythicFrame:** when the `mythic_heal_cutout` tool is available, call it with `image` instead of running the scripts by hand. It does the cut, the score and the proof sheet in one step, and never overwrites a file. Thin lines such as bowstrings can vanish; compare with the original.

Two scripts in `scripts/` (Python 3; install once: `pip install numpy scipy opencv-python`). They never overwrite their input.

```bash
# best: from the raw picture on its flat green / magenta / blue background
python heal_edges.py raw.png healed.png --key auto --height 1400 --trim
# raw picture gone: heal the finished cut-out, name the colour that was removed
python heal_edges.py cutout.png healed.png --key magenta
# always: score it and draw the worst spots, before and after, on dark, red and light
python check_edges.py healed.png --before old_cutout.png --key magenta --sheet proof.png
```

## Workflow
1. **Find the raw picture.** Healing from raw beats healing a cut-out: the colour is still there to measure.
2. Run `heal_edges.py`. Set the final size here with `--height`: one resize only, never again afterwards.
3. Run `check_edges.py` with `--sheet`. A failed limit means fix it; passing does not mean done.
4. **Look at the sheet, then at the whole figure** on the real game background at game size. Check hair tips, thin blades, notches between strands, openings (guards, arm gaps), gold or coloured trim on the edge.
5. Only then replace the game file: back up the old one, keep the `.meta`, show it on the project's review page.

## What goes wrong, and what heals it

| What you see | Cause | Healing |
|---|---|---|
| Olive or purple outline | Picture generators store colour at half size, so the background's hue leaks 2-3 px into thin ink. Brightness stays sharp | Remove only the hue leaning toward the key, compared with clean paint deeper inside |
| Dots and dashes along a line | 1-2 px ink, enlarged, then lit by a rim shader or shrunk by the UI | Average along the line's own direction, never across it, so it stays thin |
| Stair-steps | Hard threshold, or enlarging a hard mask | Keep the soft coverage, smooth along the contour, then restore a one-pixel edge |
| White or dark halo | Resizing with foreign colour under transparent pixels; Lanczos rings beside ink | Continue the edge colour outward first, resize once with cubic, clamp overshoot |
| Halo only in the engine | Bilinear filtering and mipmaps read the hidden colour of transparent pixels | Edge colour bled under all of the transparent area |
| Coloured speck in a notch or armpit | The gap never reaches pure background colour | Small key-hued pockets are opened by their own strongest pixel |
| Outline eaten away, thin hair gone | "Shrink the mask 2-3 px" | Never do that on inked art. The ink is the edge |

## Rules
- **Never erode, choke or peel** the mask to hide a fringe on outlined art. Fix the colour, keep the shape.
- Never threshold alpha to 0 or 1. Never save a cut-out as JPEG. Never enlarge twice.
- Never patch by painting a new uniform stroke around the figure: line weight is part of the drawing.
- Animation frames: same options for every frame, then watch the loop. An edge that is clean but different per frame flickers.
- Glow, smoke, fire and glass are not cut-outs with an edge. Draw them on black and add them as light, in their own layer.
- If the art itself is broken (melted fingers, a cut wing, a missing blade tip) redraw it. This heals edges, not drawings.

## Prevent it when generating
- Pick the key furthest from the figure's edge colours: green for red, purple, blue or skin; magenta for green or teal; blue for gold and red. Never a key that is in the design.
- Ask for: one flat background colour, no gradient, glow, shadow or floor; a clean, closed, dark outline of even weight; the whole figure with space around it.
- Generate as large as possible. Every enlargement makes a 1 px line worse; above about 1.5x expect a softer edge.
- Keep the raw file next to the cut one, always.

## Unity
- `Alpha Is Transparency` on, sprites uncompressed or BC7, clamp wrap, max size not below the picture.
- Shaders: straight alpha is fine with healed files. If a custom shader blurs or offsets the sprite, multiply colour by alpha before mixing and use `Blend One OneMinusSrcAlpha`.
- A rim light read from alpha brightens the ink line itself, so a broken line shows twice as much. Heal the art first, then tune the rim.

## Scores (`check_edges.py`)
`tint` % of edge pixels leaning to the key; `residue` plain key pixels left; `beads` dots along the line; `steps` stairs; `specks`, `pinholes` counts; `padding` bad hidden colour; `touches` sides where the figure is cut. The scores only judge the edge, never whether the drawing is right.

Measured on two game illustrations, old cut-out to healed: the first, tint 20.5 to 0.2, beads 1.9 to 0.9, padding 11.8 to 0. The second, tint 70.3 to 1.6, beads 2.5 to 1.8, padding 25.7 to 0. Pixels deeper than 7 px inside: 0 changed.

## Options worth knowing
- `--band 3`: depth in source pixels where colour is distrusted. Raise to 4 for soft or heavily compressed art, lower to 2 if coloured trim right on the edge loses its hue.
- `--line 0.8`: smoothing along the line. 0 for pixel art or deliberately rough brush edges.
- `--islands 60`: loose bits smaller than this are deleted. Lower it if the design has small floating shards.

## Where the method comes from
- Colour at half resolution moves the matte edge: [frameos.studio](https://frameos.studio/blog/green-screen), [forasoft.com](https://www.forasoft.com/learn/video-quality/articles-vqm/color-artifacts-bleeding-subsampling)
- Extending good colour out over a bad edge: [Nuke EdgeExtend](https://learn.foundry.com/nuke/content/comp_environment/filters/extending_edges.html); strong correction at the edge only: [vitrina.ai](https://vitrina.ai/blog/green-screen-keying-techniques-spill-removal-clean-edges)
- Foreground colour estimation: [Fast Multi-Level Foreground Estimation](https://arxiv.org/pdf/2006.14970), [PyMatting](https://pymatting.github.io/foreground.html)
- Smoothing along a line's direction: [Coherent Line Drawing](https://cg.postech.ac.kr/papers/kang_npar07_hi.pdf), [Coherence-Enhancing Filtering](https://onlinelibrary.wiley.com/doi/10.1111/j.1467-8659.2011.01882.x)
- Resizing with alpha: [premultiplied Lanczos](https://dev.to/lxhsoluto-star/upscaling-transparent-pngs-in-browser-js-premultiplied-lanczos-3-hard-alpha-3ed6), [resampling explained](https://cropshrink.com/image-resampling-explained)
- Hidden colour under transparency: [Unity alphaIsTransparency](https://docs.unity3d.com/2020.3/Documentation/ScriptReference/TextureImporter-alphaIsTransparency.html)
- If a picture has no flat background at all: [ToonOut](https://huggingface.co/joelseytre/toonout), a background remover tuned for anime (listed as MIT; not installed or tested here). Heal its result afterwards.
