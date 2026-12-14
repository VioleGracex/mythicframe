---
name: mf-visualize
description: >
  Make an explanatory visual or diagram-style image with Gemini through MythicFrame BEI.
argument-hint: "<prompt> [reference image path]"
---

# MythicFrame BEI `/mf-visualize`

When the user runs `/mf-visualize [prompt]`:

1. Call `mythic_status`. If the server is offline call `mythic_launch_server`; if no Gemini tab is open call `mythic_open_tab` with `target: 'gemini'`.
2. Call `mythic_bei_generate` right away (do not stop to confirm) with:
   - `prompt`: the user's text, verbatim
   - `mode`: `'visualize'`
   - `images`: any reference image paths the user gave
   - `chatSessionMode`: `'same_chat'` for follow-up tweaks, `'new_chat'` for an unrelated subject

3. Report the saved file path as a clickable link, its size in MB, the mode, and the active chat name and account (email, tier) from the result.
