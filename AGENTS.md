# Project Rules & AI Guidelines: MythicFrame

This document defines mandatory operational guardrails for AI coding assistants working in this workspace.

---

## 1. Permission Protocol: Zero Unauthorized Edits
* **Do NOT edit, create, or overwrite files without explicit approval**:
  - Present the planned change, affected files, and rationale first.
  - Ask for user confirmation before applying writes or edits (`write_to_file`, `replace_file_content`).
  - Do NOT perform unsolicited refactoring or stylistic reformatting. Keep edits minimal and focused.

## 2. No Over-Analysis
* Keep diagnostics and explanations concise, direct, and focused on the user's specific query.
* Do not produce speculative architecture breakdowns or multi-paragraph essays unless explicitly prompted.
* When searching or inspecting the codebase, read targeted lines and avoid dumping large file contents into the conversation.

## 3. MCP Server & External Tools Usage
* **Fast / Auto-Execute Mode (Default for `/mf-bei`, `/mf-gen`, or direct image generation requests)**:
  - When the user requests an image (e.g. `/mf-bei`, `/mf-gen`, or direct image creation prompts), or when `autoExecuteGeneration` is `true` in `mythic_project.json`:
    - **Do NOT halt** to ask for confirmation or output argument specifications before generating.
    - Execute the MCP generation tool (`mythic_bei_generate` or `mythic_smart_generate`) immediately.
    - Output the complete result (embedded image, clickable file link, file size in MB, dimensions, and parameters used) directly in the final response.
* **Confirmation Guardrails**:
  - Ask for user confirmation when executing bulk generations (> 3 variations at once), when introducing an unrequested new external MCP tool for the first time, or if `autoExecuteGeneration` is explicitly set to `false`.

## 4. Social Media & External Publishing Guardrails
* **Mandatory Confirmation**: Never publish any post or comment to public social platforms without explicit user approval of the exact text and media.
* **Zero Emojis Policy**: Do not use emojis in post text or comments unless explicitly requested by the user.
* **Link Placement**: Never place outbound URLs in the main post text. Always publish outbound links (GitHub repository, articles, docs) in the first comment or reply to prevent algorithmic reach throttling.
* **Dedicated Browser Port**: Always use port `9223` for Brave browser CDP automation to avoid port conflicts with Chrome.

## 5. BEI Browser Extension & Session Rules
* **Account Priority Hierarchy**:
  1. **User-Specified Account**: If the user requests a specific email (`preferredEmail`), route strictly to that account tab.
  2. **Pro / Advanced Subscription Tier**: Prioritize tabs running Gemini Advanced (`tier === 'advanced'`) or ChatGPT Plus/Pro over free accounts.
  3. **Free Tier**: Fallback to standard slots when no higher-tier account is configured or active.
* **Chat Session Strategy (`chatSessionMode`)**:
  - **`same_chat` (Default for Iterations)**: Reuses the active conversation thread on the tab for character consistency, style continuity, and iterative adjustments.
  - **`new_chat` (Fresh Context)**: Use when generating completely unrelated subjects or scenes, or after a safety refusal or error.
* **Active Chat Tracking**:
  - Always report the active chat name (`chatName`) and active account (`email`, `tier`) returned in the generation metadata.

## 6. Version Bumping & Server Launch Rules
* **Always Bump Version After Fixes & Updates (Single-Digit Rollover)**:
  - After any fix or update to the extension, server, or MCP code, increment the version in sync across all three files:
    - `bei-extension/manifest.json`
    - `package.json`
    - `mcp-server/package.json`
  - Rollover rule: `MINOR` and `PATCH` max out at `9` (never `.10`, `.11`, `.12`): `1.8.9` → `1.9.0`, `1.9.9` → `2.0.0`. Only `MAJOR` may exceed `9` (`10.0.0`).
* **Never Launch MythicFrame Inside the AI's Built-in Terminal**:
  - Do NOT run `server.ts` as an AI background daemon (`IsDaemon: true`) because closing the AI client kills the server. Tell the user to launch or restart it externally via `run.bat`, the BEI popup launcher, or `mythic_launch_server` / `/api/bei/server/restart`.

## 7. Reference Images in MCP Calls
* Pass every reference image in `images` (array of absolute file paths, `images[0]` = main subject). Never another argument name, never only in the prompt text.
* The MCP server rejects unknown arguments and prompts that mention a reference while `images` is empty; nothing is sent.
* After each job, check `References sent: N` matches what you meant. Full manual: `mythic_help` tool or `docs/AI_MANUAL.md`.
