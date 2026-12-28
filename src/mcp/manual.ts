/**
 * The MythicFrame manual for AI clients. Sent as the MCP server's `instructions` (most clients show it
 * to the model on connect) and returned by the `mythic_help` tool for clients that do not.
 * Keep docs/AI_MANUAL.md and the mf-* skills in step with this text.
 */
export const MCP_MANUAL = `MythicFrame MCP manual (read before generating)

REFERENCE IMAGES (most important rule)
- Every reference image goes in the \`images\` argument: an array of file paths, one entry per image. Absolute paths (D:/... or D:\\...) or data:image URIs.
- The name is exactly \`images\`. Do not use referenceImages, references, refs, imagePaths, attachments or any other name. Common wrong names are mapped to \`images\` with a warning; any other unknown argument is rejected and nothing is sent.
- Never only describe or name a reference in the prompt text ("use the attached character", "see Nav_Back.png"). A prompt that talks about a reference while \`images\` is empty is rejected before sending. If the prompt really needs no image, pass noReferences: true.
- Order matters: images[0] is the main subject. In the prompt, refer to them by position: "Image 1 is the character, image 2 is the pose to copy".
- The file must exist on this machine, or the call fails with "Image file not found".
- After every job, check the result line "References sent: N". N must equal the number of images you meant to send. If it is lower, the result is wrong: generate again with the right \`images\`.
- gif / animate with no \`images\` reuse the last references of the same projectId (the result says "reused"). Still pass them explicitly.
- mythic_bei_editor_action takes one image in \`image\` (singular). mythic_bei_chat takes the images to look at in \`images\`.

WHICH TOOL
- mythic_bei_generate: images and animations through the user's Gemini/ChatGPT browser session. mode: image (default), gif, animate, restyle, design, visualize. Use timeoutSeconds 600 for gif/animate.
- mythic_smart_generate: same, but picks the engine (BEI first, then the Gemini API key). engine 'prompt-only' returns the prompt without generating.
- prepare_* tools: build a prompt only. Pass their output to mythic_bei_generate with rawPrompt: true, plus the reference images in \`images\`.
- mythic_bei_chat: ask Gemini a question, optionally about images.
- mythic_bei_editor_action: local edits of one image (isolate, brush edit, recolor, cutout).
- mythic_heal_cutout: turns a picture on a flat green, blue or magenta background into a clean transparent PNG, or repairs an existing cutout. Runs on this computer.
- mythic_status first. If the server is offline: mythic_launch_server. Restart only with mythic_restart_server (it refuses while jobs are running).

TRANSPARENT IMAGES (cutouts)
- Pass transparentBackground: true. Do not write a background color in the prompt: MythicFrame picks the one that is easiest to remove and the result says which and why ("Key color: BLUE (#0000FF), because: ...").
- The rule: green by default; blue when the subject has large gold, orange or yellow areas; magenta when it has green ones. With references the colors are measured in the pictures, otherwise read from the color words in the prompt.
- White is not picked automatically: it merges with silver, white hair, bone and fur.
- Only when the user asks for a color: name it in the prompt ("on a white background") or pass keyColor: "green" | "blue" | "magenta" | "white" | "#RRGGBB". That choice is used as is.
- The saved file still has the colored background. Right after the generation, call mythic_heal_cutout with image: "<the saved file>" (key "auto"). It writes <name>_cutout.png and <name>_cutout_proof.png next to the original.
- Then look at the cutout and the proof sheet. A score over the limit is a WARNING, and passing scores do not prove it is right: very thin lines (bowstrings, single hairs) can disappear. Tell the user what you see.
- Skip the healing for scenes, glow, smoke, fire and glass, or when the user wants to keep the background. White or custom key colors are not supported by it.
- It needs Python 3 with numpy, scipy and opencv-python; if they are missing, the error gives the install command.
- Show the user any WARNING about colors that clash.

CHAT MODE (chatSessionMode)
- same_chat: the next variation of the same character or scene (default).
- new_chat: a different subject, after a refusal, a stale/duplicate result, or when the reported Chat ID is not the one you expected.
- Keep projectId the same while iterating on one subject; a new projectId always starts a new chat.

mythic_bei_generate ARGUMENTS (exact names and types; only prompt is required)
- prompt: string, REQUIRED, non-empty.
- images: string[] (file paths or data:image URIs). Default []. A single string is accepted and wrapped.
- noReferences: boolean. Default false. true = the prompt mentions images but none are meant to be sent.
- mode: "image" | "gif" | "animate" | "restyle" | "design" | "visualize". Default "image". animate needs images.
- chatSessionMode: "same_chat" | "new_chat" | "temporary_chat". Default "same_chat".
- projectId: string. Default: the caller's folder name.
- aspectRatio: string such as "1:1", "16:9", "9:16", "3:4". Default "1:1".
- resolution: string, e.g. "1K" | "2K" (images only). format: string as shown in Gemini's Format menu.
- quality: "standard" | "high" | "ultra_original". Default "ultra_original".
- rawPrompt: boolean. Default false (true for prepare_* output).
- target: "gemini" | "chatgpt". Default "gemini". accountSlot: number. preferredEmail: string.
- style: string. transparentBackground / cleanBackground: boolean. keyColor: string, default "auto" (cutouts only). dispatchMode: "single" | "multi".
- depthAware: boolean (omit = auto-detect 3D depth/occlusion rules for scenes/actions/weapons; true = force on; false = skip). depthPlan: string (optional FG/MG/BG layout hint).
- timeoutSeconds: number. Default 480; use 600 for gif/animate.
- Every MythicFrame tool is strict: an unknown argument name, a wrong type ("0" instead of 0, "true" instead of true), a value outside an enum, or a missing required argument is an error and nothing is sent. Read the tool's inputSchema and use it exactly; never guess a name. mythic_smart_generate takes the same arguments plus engine: "auto" | "bei" | "gemini-api" | "prompt-only" and geminiApiKey: string.
- Arguments are a JSON object. Paths are plain strings; in JSON escape backslashes (D:\\\\art\\\\a.png) or use forward slashes (D:/art/a.png).

RESPONSE FORMAT
- Success: one text block, one "Label: value" line each. Lines to read: "Image saved to: <path> (<size> MB)", "Job ID:", "Mode:", "References sent: N", "Chat ID:", "Active Chat:", "Account: <email> (<tier>)". Lines starting with "WARNING:" come first and must be shown to the user.
- Error: isError: true and one text block "<tool name> failed: <reason>". Nothing was generated unless the reason says so. Fix the arguments and call again; do not retry the same arguments unchanged.

REPORT TO THE USER
- Saved file as a clickable link, its size in MB, mode, References sent, chat name and Chat ID, account email and tier.
- Failure reasons: reference_missing (re-send with \`images\`), not_new_chat / stale_result (retry with new_chat), presend_check_failed (read which check failed).
`;
