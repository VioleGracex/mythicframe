---
name: mf-restyle
description: >
  Restyle a reference image (new art style, same subject) with Gemini through MythicFrame BEI.
argument-hint: "<prompt> [reference image path]"
---

# MythicFrame BEI `/mf-restyle`

When the user runs `/mf-restyle [prompt]`:

1. Call `mythic_status`. If the server is offline call `mythic_launch_server`; if no Gemini tab is open call `mythic_open_tab` with `target: 'gemini'`.
2. Call `mythic_bei_generate` right away (do not stop to confirm) with:
   - `prompt`: the user's text, verbatim
   - `mode`: `'restyle'`
   - `images`: any reference image paths the user gave
   - `chatSessionMode`: `'same_chat'` for follow-up tweaks, `'new_chat'` for an unrelated subject
   - A reference image is required; put the target style in the prompt.
3. Report the saved file path as a clickable link, its size in MB, the mode, and the active chat name and account (email, tier) from the result.
