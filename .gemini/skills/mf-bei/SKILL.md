---
name: mf-bei
description: >
  Generate images via MythicFrame BEI (Browser Extension Interface) with ZERO API key required. Uses active Google Gemini or ChatGPT browser sessions in Chrome.
argument-hint: "<prompt>"
---

# MythicFrame BEI Generator (`/mf-bei`)

When the user runs `/mf-bei [prompt]` or asks to generate an image using BEI:

## Step 1: Health & Engine Check
Call `mythic_status` to verify system health.
- If the server is offline (`serverRunning: false`), call `mythic_launch_server` to launch `localhost:3488` and the BEI bridge (`port 58925`).
- Check if BEI has an active Gemini or ChatGPT tab:
  - If `tabs.length === 0` or no active tab is found, ask the user with `ask_question`:
    - Question: *"BEI needs an active Google Gemini tab in Chrome. Would you like to open it now?"*
    - Options:
      - `(Recommended) Open Gemini tab in Chrome` -> Call `mythic_open_tab` with `target: 'gemini'`.
      - `I will open Chrome manually` -> Instruct user to open `https://gemini.google.com` and ensure the MythicFrame BEI extension is enabled.

## Step 2: Quality & Preferences Gate
Before dispatching:
- If quality is not specified and user hasn't chosen "Remember choice":
  Use `ask_question`:
  - **Question**: *"What image download quality do you want for this generation?"*
  - **Options**:
    - `(Recommended) Ultra Master (Full original uncompressed master asset, highest quality)`
    - `High Quality (2K resolution web asset)`
    - `Standard Preview (Fastest extraction, in-chat preview resolution)`
- If user indicates they want to remember their choice, note it for subsequent generations in this session and use the chosen quality option (`ultra_original`, `high`, or `standard`).

## Step 3: Generation Dispatch
- Call `mythic_bei_generate` with:
  - `prompt`: the user's prompt (or optimized prompt if style/framing options were specified).
  - `aspectRatio`: requested aspect ratio (default `'1:1'`).
  - `target`: `'gemini'` (default) or `'chatgpt'`.
  - `accountSlot`: selected slot if specified.
  - `quality`: `'ultra_original'` | `'high'` | `'standard'`.
  - `images`: array of reference images if provided by user.

## Step 4: Present Image & Link
When `mythic_bei_generate` returns the local file path:
1. Embed the generated image using standard markdown: `![Generated Image](file:///...)`.
2. Provide a clickable markdown link: `[filename](file:///...)` so the user can easily open it in their IDE or image viewer.
3. Show metadata: Account used, Job ID, and chosen download quality mode.

## Nano Banana 3 Tool Selection (Speed vs. Precision)
- **Fast Default (`mythic_bei_generate`)**: ~10–25s, $0 API cost. Supports Nano Banana 3 prompt features (HEX color codes like `#9333EA`, explicit font names, and `chatSessionMode: 'same_chat'` multi-turn edits). Use this for 90% of generation and iteration tasks.
- **Interactive Editor (`mythic_bei_editor_action`)**: ~35–90s+, $0 API cost. Opens Gemini Web's Nano Banana 3 editor (`Analyzing your image...` + toolbar) for surgical `isolate_object`, `brush_edit`, `split_layers`, `transparent_cutout`, or `recolor_hex` operations. Use only when localized pixel/layer control is needed without regenerating the whole scene.

## Transparent images (cutouts)
- Subject to be cut out (character, prop, sprite): pass `transparentBackground: true`. MythicFrame then picks the background color that is easiest to remove: green by default, blue for gold or yellow subjects, magenta for green ones. Do not name a background color in the prompt and do not set `keyColor` unless the user asked for a color. Report the `Key color:` line of the result (color and reason).
- Then call `mythic_heal_cutout` with the saved image: it writes the transparent PNG and a proof sheet. Look at both, and report its warnings and any thin line that went missing.

<!-- mf-references:start -->
## Reference images (never skip)
- Pass every reference image in `images`: an array of absolute file paths, one per image (`images[0]` is the main subject). That exact name only: `referenceImages`, `references`, `refs` and the like are wrong.
- Never only mention a reference in the prompt. A prompt that talks about an attached or reference image while `images` is empty is rejected before sending; pass `noReferences: true` only if no image is meant.
- In the prompt, refer to images by position: "Image 1 is the character, image 2 is the pose".
- After the job, check `References sent: N` in the result. If N is lower than the images you meant, generate again with the right `images`.
- Full argument list, types, response and error formats: call `mythic_help` (or read `docs/AI_MANUAL.md`).
<!-- mf-references:end -->
