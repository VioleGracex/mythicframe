---
name: mf-gif
description: >
  Make an animated GIF with Gemini through MythicFrame BEI (no API key). Saves the raw animated file (.gif, animated .webp or .mp4) in outputs/bei without flattening it.
argument-hint: "<prompt> [reference image path]"
---

# MythicFrame BEI `/mf-gif`

When the user runs `/mf-gif [prompt]`:

1. Call `mythic_status`. If the server is offline call `mythic_launch_server`; if no Gemini tab is open call `mythic_open_tab` with `target: 'gemini'`.
2. Call `mythic_bei_generate` right away (do not stop to confirm) with:
   - `prompt`: the user's text, verbatim
   - `mode`: `'gif'`
   - `images`: any reference image paths the user gave
   - `chatSessionMode`: `'same_chat'` for follow-up tweaks, `'new_chat'` for an unrelated subject
   - GIF results are saved as is. Do not convert them to PNG.
   - With a reference image (character, sprite), say what it should do, for example: "taking out an arrow and shooting".
3. Report the saved file path as a clickable link, its size in MB, the mode, and the active chat name and account (email, tier) from the result.
