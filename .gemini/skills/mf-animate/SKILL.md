---
name: mf-animate
description: >
  Animate an existing image into a short looping GIF with Gemini through MythicFrame BEI.
argument-hint: "<prompt> [reference image path]"
---

# MythicFrame BEI `/mf-animate`

When the user runs `/mf-animate [prompt]`:

1. Call `mythic_status`. If the server is offline call `mythic_launch_server`; if no Gemini tab is open call `mythic_open_tab` with `target: 'gemini'`.
2. Call `mythic_bei_generate` right away (do not stop to confirm) with:
   - `prompt`: the user's text, verbatim
   - `mode`: `'animate'`
   - `images`: any reference image paths the user gave
   - `chatSessionMode`: `'same_chat'` for follow-up tweaks, `'new_chat'` for an unrelated subject
   - A reference image is required; ask for one only if none was given.
3. Report the saved file path as a clickable link, its size in MB, the mode, and the active chat name and account (email, tier) from the result.
