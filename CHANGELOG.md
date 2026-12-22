# Changelog

All notable changes to MythicFrame are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [2.0.0] — 2026-12-23

### Added (transparent PNGs from the MCP)
- New MCP tool `mythic_heal_cutout`: turns a picture on a flat green, blue or magenta background into a transparent PNG, takes the color fringe off the edge, repairs broken outlines, and returns edge scores with a proof sheet. The original is never overwritten.
- The `cutout-edge-healing` skill ships with the project in `.gemini/skills`. The tool needs Python 3 with `numpy`, `scipy` and `opencv-python`.
- The generation result, the AI manual and the `mf-bei` and `mf-gen` skills tell the AI to run it after each cutout.

### Fixed
- The Gemini copies of `mf-bei` and `mf-gen` were missing the key color rules from 1.9.9.

## [1.9.9] — 2026-12-23

### Added (automatic key color for cutouts)
- Transparent images no longer always use a white backdrop, which merged with silver, white hair, bone and fur. The color that is easiest to remove is chosen per subject: green by default, blue for gold or yellow subjects, magenta for green ones. It is measured in the reference images, or read from the color words in the prompt.
- A color named in the prompt ("on a white background"), the new `keyColor` argument or a swatch in the panel is always used as is. Prompts with no color that is safe get a warning.
- The result and the job log state the key color and the reason.
- Web app: Auto and blue swatches, shown for both transparent modes. The background remover recognises blue backdrops.

### Changed
- `mythic_extract_props` prompts no longer name a white background.

## [1.9.8] — 2026-12-23

### Fixed (reference images attached twice)
- Three references could be sent as six or more: when thumbnails took over 1.2 s to show, the same files were uploaded again by drag & drop, paste and a retry. Another method now runs only when Gemini shows no sign of the first upload.
- Repeated references are removed before sending, keeping the original order. Each removal is confirmed on the page; if it cannot be, the references are cleared and uploaded once more.
- The pre-send checks need the exact number of references (they accepted extras) and count again right before the send click. A wrong count fails the job without sending the prompt.
- Upload success was reported from loose page matches, even with no reference attached. All steps now use one strict count.

### Added
- Job log step `references_deduplicated` (found, removed, confirmed), and attachment markup in failure snapshots (`logs/dom`).

## [1.9.7] — 2026-12-22

### Added (signed-out Google accounts)
- The extension recognises a signed-out Gemini page in any language (Google's sign-in link instead of the account button) and never sends a prompt from it.
- A signed-out slot is marked, remembered across browser restarts and skipped by account selection, even when it was requested. Its running and queued jobs move to another account, within `allowedSlots` / `allowReroute`. The mark clears when the slot shows a signed-in page again.
- The popup, `mythic_status` and `mythic_get_settings` show which slots are signed out; errors name them.

### Fixed
- A signed-out page reported the email remembered for its slot, so it kept receiving jobs.
- `allowedSlots` and `allowReroute` were lost once a job started, so a retry could use an account outside the list.

## [1.9.5] — 2026-12-20

### Fixed (reference images silently dropped)
- `mythic_bei_generate` / `mythic_smart_generate` read only `images`; a call with `referenceImages` went out with no reference and no warning. Common wrong names (`referenceImages`, `references`, `refs`, `imagePaths`, `attachments`, ...) are now moved to `images` with a WARNING line in the result, and any other unknown argument is rejected before sending.
- A prompt that mentions an attached/reference image while `images` is empty is rejected before sending (`noReferences: true` to override).
- `mythic_smart_generate` no longer drops references on the API route: it refuses instead.
- Every MCP tool is now strict (`additionalProperties: false` and checked on each call): unknown argument names, wrong types (`"0"` for a number), values outside an enum and missing required arguments fail with a list of the valid arguments and their types; nothing is sent. `styleSnippet` is still accepted as an old name for `style`.
- `PROMPT_DISPATCHED` in the audit log now shows the image count and flags 0-image jobs whose prompt mentions a reference.

### Added
- MythicFrame manual for AI clients: sent as the MCP server instructions, returned by the new `mythic_help` tool, and in `docs/AI_MANUAL.md`. Exact argument names and types, required vs optional, response and error formats.
- Reference-image rules added to every mf-* and ask-bei skill (project, Claude and Gemini/Antigravity copies), AGENTS.md and GEMINI.md.

## [1.8.9] — 2026-12-20

### Fixed (chat switches to an old chat mid-prompt)
- The Aspect ratio and model pickers searched the whole page and could click a sidebar chat whose title contained "Aspect Ratio" or "model", which opened that old chat after the reference upload. Both now search only the input box and skip sidebar links.
- The input box is now found by walking up from the text field until the next parent would include chat history or the sidebar, so it covers the attachment strip and the Aspect ratio / Format / Resolution row. The 1.8.8 box was too narrow and counted attached references as 0/1.

## [1.8.8] — 2026-12-20

### Fixed (new chat lands in an old chat / reference lost)
- A job's chat is now fixed before clearing and uploading. Before, the "upload chat" was recorded after the upload, so a switch to another thread during upload passed the same-chat check. `new_chat` jobs must be on a bare `/app` before upload and still on a clean `/app` with no messages at send (`new_chat_clean` in the checklist), else they fail without sending (`not_new_chat`).
- The same job no longer runs twice in one tab: the duplicate guard only worked after send, so message and executeScript dispatches uploaded and sent in parallel.
- A dropped or cancelled job stops even during upload; before, it kept running, sent its prompt and blocked the next job.
- Reload recovery keeps the chat mode decided at dispatch (a forced `new_chat` no longer falls back to `same_chat`).
- The composer clean-up and the reference count only look inside the input box (no more sidebar/chat-history clicks, no bogus counts like 22/1).
- The stall watchdog no longer reloads a tab after the prompt is sent (it killed GIF jobs mid-generation).
- Every progress step now ends with the tab's chat path, and a navigation trace (`NAV_TRACE` in the audit log) records every chat change during a job: old and new path, last click (user or script, element) and call stack.
- GIF "text instead of an image" failures include what the reply's DOM held, to fix the GIF selector from one run.

### Added
- Popup: Restart Server and Stop Server buttons (ask before cancelling running jobs).
- MCP `mythic_restart_server` (`action: restart|stop`): refused while jobs run unless `allResultsBugged: true`.
- Bridge `POST /api/bei/server/restart` and `/api/bei/server/stop` (409 while jobs run unless `force: true`).

## [1.8.7] — 2026-12-20

### Fixed
- GIF/animate jobs sent without `images` now reuse the last references of the same project (remembered for 12 hours) instead of drawing a different character. `mode: 'animate'` with no reference at all is refused. Opt out with `reuseReferences: false`. Results show `References sent: N` and which ones were reused.

## [1.8.6] — 2026-12-20

### Added
- Pre-send checklist, run right before the send click and shown in progress (`presend_checklist_ok` / `presend_checklist_failed`):
  - Blocking: references attached (count), still in the chat where they were uploaded, prompt text in the composer, Create image tag on.
  - Settings: aspect ratio, resolution, format, model. When the page shows a different value, it is re-selected once; the job fails only if the page still shows a different value. A value the page does not show is listed as unverified.
  - A failed check clears the composer and fails the job without sending (reason `reference_missing` or `presend_check_failed`, with the checklist in the error).
- New optional request options `resolution` and `format` (MCP `mythic_bei_generate` and the bridge) pick values in Gemini's Resolution and Format menus.
- Model picker readback understands Gemini's new names (Auto, Helium, Neon, Carbon).

## [1.8.5] — 2026-12-20

### Fixed
- Before pressing send, BEI checks the tab is still in the chat where the reference was uploaded and the reference is still attached. If not, the job fails with reason `reference_missing` and nothing is sent, so no quota is used. Progress shows `references_confirmed` with the chat path.
- MCP: `chatSessionMode` description tells the calling AI when to pick `same_chat` or `new_chat`; results show `Chat ID`.

## [1.8.4] — 2026-12-20

### Fixed
- Two jobs fighting over one Gemini tab: a second job sent to a tab that is already running one (for example from two AI clients on the same account) started at once and both acted on the page, so the tab moved to another chat after the reference upload and the prompt went out without its reference. The tab now runs one job at a time; the second waits.
- After the extension is reloaded, the old content script copy kept running in open Gemini tabs next to the new one (the old copy clicked sidebar chats). It now stops acting on the page once it detects the reload.
- `reset-session` no longer navigates a tab that has a job running on it.

## [1.8.3] — 2026-12-20

### Fixed
- Old GIF returned for new jobs: recovery after a tab reload matched the job's message by the first 160 characters of the prompt only, so prompts that share an opening (same character, different action) matched an older turn. Turns now must match both the start and the end of the prompt.
- Recovery only takes a result from the chat the prompt was sent in; the job's chat link is saved only after sending.
- `new_chat` now checks the chat is empty before sending: it loads a clean chat once, then fails with reason `not_new_chat`.
- Bridge refuses a result whose bytes (md5) match one returned by another job in the last 12 hours (reason `stale_result`). Results now include `metadata.chatId`.
- `chatName` no longer reads the first sidebar title; it uses the selected chat or the page title.

## [1.8.2] — 2026-12-20

### Fixed
- BEI no longer sends a prompt before the character reference is attached. Before pressing send it waits up to 20s for the reference to show in the composer, re-attaches it once in the same chat (no new chat), and fails the job with reason `reference_missing` instead of sending without it.

## [1.8.1] — 2026-12-20 *(BEI Extension v1.8.1)*

### Fixed
- **"New chat" opened an existing chat (often one another PC was using)**: the New-chat button selector also matched every recent-chat link in the sidebar (`a[href*="/app"]`). Now only the real New-chat control is used; if the page is still in a thread afterwards, a clean `/app` page is loaded and the unsent job re-dispatched there.
- **GIF mode: "Gemini completed response with text instead of an image: 'Your GIF is ready!'"**: GIF jobs keep polling for up to 150s after a GIF/animation caption instead of failing at 12s. Reload recovery now finds and delivers `<generated-video>` GIFs (raw animated file).
- **GIF mode: stale GIF from an earlier chat returned as the result**: only GIFs inside the reply under this job's own prompt count, and any GIF source already on the page before submission is rejected.
- **Composer not found after a stall/reload**: the pre-send check waits up to 8s for Gemini to re-mount the input box (was 200ms); if the composer is still missing, a clean chat page is loaded and the job retried once before failing.
- **HTTP 499 for non-cancel failures**: only real cancels return 499. Error bodies now carry `reason` (`text_only`, `stale_result`, `composer_missing`, `prompt_lost`, `limit`, `offline`, `tab_closed`, `timeout`, `blocked`, `cancelled`, `unknown`) and `retryable`.
- **Chrome restart killed queued jobs**: jobs not yet sent to Gemini are kept when their window closes and re-queued after reconnect if the server is still waiting; a tab closed mid-queue moves unsent jobs to another tab. Jobs already sent fail with a clear `tab_closed` message (never re-sent).

### Added
- **Per-request account control**: `allowReroute: false` keeps a job on its account (no retry on another slot); `allowedSlots: [..]` restricts both the first pick and every reroute to those slots.

## [1.8.0] — 2026-12-17 *(BEI Extension v1.8.0)*

The app, MCP server and BEI extension now share one version number.

### Fixed
- **Gemini quota banner not detected**: "Limit reached · Resets 4:15 PM" above the input box is now read before sending and while waiting. The prompt is not sent, the account is skipped until the reset time Gemini shows, and the error says when it resets.
- **Two PCs on the same Google account sharing one chat**: before reusing a chat, the tab checks that the last message in it was sent from this device. If the other device wrote into it, a new chat is started.
- **History images that lost their file**: removed on load, with a "Remove missing" action in the Library; the extension popup opens faster.
- **Prompt bugs**: Cutout Mode only applies to cutout jobs, custom art styles are no longer swapped for a built-in one, framing words ("dressed as", "desk") no longer trigger the wrong shot, continuity flags read as sentences.

### Changed
- **Shorter prompts** with shared "avoid" lines; one default aspect ratio (1:1), unsupported ratios snap to the nearest one; Turnaround uses the selected engine.
- **MCP**: `prepare_*` tools return a prompt (render with `rawPrompt: true`); new `projectId` on `mythic_bei_generate` / `mythic_smart_generate` (a new project always starts a new chat); fixed schemas, timeouts and validation; the Gemini API route uses `gemini-3.1-flash-image`; `batch_studio_generate` renamed `mythic_batch_generate`.

---

## [1.7.4] — 2026-12-15 *(BEI Extension v1.6.10)*

### Fixed
- **One request generating the same image in 3 tabs**: a slow job (often an edit with an attached image) was stopped and resent in the same tab after 150s, then rerouted to another account, then dropped by the bridge while still rendering, so the caller resent it. Now: one attempt per job, the content script keeps waiting while Gemini is generating, stuck/timed-out jobs are no longer rerouted, and the bridge runs each job to its full time limit instead of a 3-minute silence cut-off.
- **Saved images belonging to another job**: removed both MCP fallbacks that took the newest `Gemini_Generated_Image` file from Downloads, and a Chrome download is only matched to a full-size capture when exactly one capture is waiting. Timeout errors tell the caller not to resend.
- **Quota limits blocking working accounts for hours**: Gemini's reset time is now read from the reply ("in 3 hours", "at 4:30 PM", "16:45", "tomorrow", "Dec 16", Russian forms) and always wins. Without one, the guess is 30 min (doubling to max 3h on re-hit) instead of 3h+, old stored guesses are capped on load, a requested account with a guessed limit gets a probe job, and any successful image clears the account's limit.
- Rerouted jobs keep their `mode` (GIF stays GIF).

---

## [1.7.1] — 2026-12-10 *(BEI Extension v1.6.7)*

### Fixed
- **Sidebar conversation context menus opening repeatedly**: `clickDownloadForImage()` in `gemini_content.js` fell back to `document` when no response container matched `imgEl.closest(...)`, causing `querySelectorAll("button[aria-label*='more' i]...")` to click every conversation's `⋮` menu in the left sidebar (`Share conversation / Pin / Rename / Delete`). Added `isInsideNavigationOrSidebar()` filtering across `clickDownloadForImage()` and `ensureCreateImageMode()`, scoped `clickDownloadForImage()` strictly to non-null containers (including `[role="dialog"]`), and used `Escape` / `.cdk-overlay-backdrop` to dismiss menus cleanly.
- **Nano Banana 3 `Edit` button detection**: `openNanoBananaEditor()` now prioritizes clicking the `"Edit"` overlay button on Gemini Web images before falling back to clicking the image itself.

---

## [1.7.0] — 2026-12-10 *(BEI Extension v1.6.6)*

### Added
- **Nano Banana 3 Interactive Editor Automation (`bei-extension` + MCP)**:
  - Added opt-in `EDITOR_ACTION` support in `gemini_content.js` and `background.js` to open Gemini Web's Nano Banana 3 image editor, wait for `"Analyzing your image..."` segmentation, select toolbar tools (`prompt`, `brush`, `isolate`, `layers`, `effects`), dispatch normalized canvas strokes, and harvest full-res outputs.
  - Added `/api/bei/editor-action` in `beiBridge.ts`, `executeBeiEditorAction` in `beiClient.ts`, and `mythic_bei_editor_action` in `src/mcp/index.ts`.
  - Added `GenerationModel.NANO_BANANA_3` (`gemini-nano-banana-3`) and native `background: 'TRANSPARENT'` `imageConfig` support in `geminiService.ts`.
  - Updated `mf-bei` skill and MCP tool descriptions with Speed vs. Precision routing guidance.

---

## [1.6.14] — 2026-12-07 *(BEI Extension v1.6.5)*

### Fixed
- **Another PC on the same Google account caused wrong downloads**: Gemini syncs chats across devices, and the watcher treated any new response in the chat as this job's result. It now only accepts responses under this job's own prompt (a user turn that is new since the job started and contains the prompt text, up to the next user turn). Reload recovery matches a longer prompt snippet (160 chars) so a similar prompt from the other PC is not mistaken for ours.

---

## [1.6.13] — 2026-12-07 *(BEI Extension v1.6.4)*

### Fixed
- **Tabs that stayed stuck until you switched to them**: the stall watchdog now escalates every 40s instead of stopping at keep-active: keep-active, then switch to the tab and restore the window, then reload a page that stopped responding (reload recovery resumes the job).
- **Pro accounts skipped**: `preferredEmail` / `preferredSlot` from `mythic_project.json` are now only a tie-break, so an idle Pro account wins. An account named for a single request is still honored unless it is at its limit.
- **"Extension not connected" right after auto-launch**: the bridge waits up to 30s (was 5s) and supports Brave/Edge (`preferredBrowser` or `BEI_BROWSER`). If the browser is already running it opens a Gemini tab to wake the extension. Concurrent jobs share one launch. When the extension never connects, the error says it is probably disabled and asks the user to enable it.

### Added
- **No-internet detection**: when a tab stops responding or the browser reports offline, the extension probes connectivity. While offline, running jobs fail with `INTERNET_UNREACHABLE` (asking the user to fix their connection), queues pause, and Settings shows an "Offline" badge. Queues resume automatically when the connection returns.
- **Recurring-issue summary**: failures repeated 3+ times in the last 24h (same stall step, reloads, limits, offline, identical errors) are appended to failure errors and shown in `mythic_status`, so the agent can propose a fix.

---

## [1.6.12] — 2026-11-23 *(BEI Extension v1.6.3)*

### Fixed
- **Jobs stalling while Chrome is minimized or the worker tab is hidden** (and resuming only when you switch back): Chrome stops rendering hidden, covered and minimized tabs, so Gemini's lazy images and observers never fired. Page-level visibility spoofing cannot restart rendering.
  - New **keep-active** mode (default): while a tab has queued or running work, the extension attaches `chrome.debugger` and enables focus emulation. Chrome then renders the tab as visible and focused even when minimized or behind another tab (verified with a CDP spike on Chrome 157). Detaches 30s after the tab goes idle. Chrome shows a "started debugging this browser" banner while attached.
  - **Window assist** fallback: if the debugger cannot attach or its banner is cancelled (keep-active pauses 30 min), a stall watchdog restores the window from minimized and switches to the worker tab when a hidden job stops advancing (25s before submission, 75s after). Once the tab is idle, your previous tab is restored and the window re-minimized, unless you are using that window.
  - Bringing a window to the front now restores it from minimized first (`windows.update({focused:true})` alone never un-minimized it on Windows).
  - Settings: **Background tabs** option (Keep active / Bring to front on stall / Off).
  - When MythicFrame launches Chrome itself, it adds flags that disable background throttling and hide the debugger banner (only applies if Chrome was not already running).
- **Tab sleep (Chrome / Brave Memory Saver)**:
  - Tabs with queued jobs (not only running ones) are protected from sleeping, and the "free RAM" button skips them.
  - An idle worker tab may sleep again 2 min after its queue empties.
  - Frozen tabs are unfrozen via the debugger before a job starts (or brought to the front without it).
  - If the browser replaces a tab's ID on sleep/wake, its queue, chat state and running jobs move to the new ID.
- **Audit log**: `KEEP_VISIBLE_ON/OFF/FAILED/CANCELLED`, `STALL_DETECTED` (step, seconds, real page visibility), `WINDOW_ASSIST`, `TAB_ASLEEP`, `TAB_FROZEN`, `TAB_REPLACED`.
- **Accounts that hit Gemini's image limit kept being used**:
  - The limit reply ("I can create more images as soon as your limit resets") was only read once Gemini looked finished. Gemini often still showed its stop button/loader, so the job was treated as "stuck" for 180s, then the same prompt was re-sent to the same account, and the account never got a cooldown. Limit replies are now checked on every poll and never re-sent.
  - Cooldown is now per account email (not slot) and persisted across extension restarts. Default 3h; uses Gemini's reset time when the reply contains one; re-hitting the limit within 10 min of a cooldown ending doubles it (max 12h). Transient "try again later" errors cool down 10 min.
  - A job that names a limited account goes to the next best account (Pro first). Jobs waiting in the limited account's queue move to other accounts. The job that hit the limit is retried once on another account instead of failing. If every account is limited, jobs fail immediately with the earliest reset time.
  - Settings shows "Limit · resets in Xh Ym" on limited Gemini accounts, with a **Clear** button.
  - Audit log: `ACCOUNT_LIMIT`, `ACCOUNT_SKIPPED_LIMIT`, `JOB_REROUTED_LIMIT`, `ALL_ACCOUNTS_LIMITED`, `ACCOUNT_LIMIT_CLEARED`.

---

## [1.6.11] — 2026-11-22 *(BEI Extension v1.6.2)*

### Fixed
- **Mixed old/new image downloads**: when Gemini changed the tab URL to `/app/<chat id>` after submission, the extension treated it as a reload and started a second "recovery" watcher next to the running one. That watcher grabbed the first loaded image, which was Gemini's half-rendered preview (old image fading into the new one), and returned it. The real full-size image arrived later and was discarded.
  - Recovery now runs only after a real reload: the background asks the tab whether it is still watching the job (`JOB_STATUS`) and skips recovery while it is, or while the prompt is still being dispatched.
  - The page itself also refuses a second watcher for a job it is already running.
  - Recovery after a real reload waits until Gemini has finished, matches the response to this job's prompt (never an older turn's image), requires the image to be stable across two checks, and captures the full-size master via Download (shared with the main path).
  - If the prompt is not in the chat after a reload, the job fails instead of re-sending the prompt (no duplicates).
  - A second `GENERATION_COMPLETED` for an already-finished job is dropped instead of forwarded.
- **Audit log**: every capture is logged as `IMAGE_CAPTURED` with method, size and dimensions; images under 300 KB are flagged `IMAGE_CAPTURED_SMALL` (likely a preview), and reload recoveries as `JOB_RECOVERY`.

---

## [1.6.10] — 2026-11-22 *(BEI Extension v1.6.1)*

### Fixed
- **Pro accounts were never preferred**:
  - Tier detection looked for the retired "Gemini Advanced" label, so every account was treated as free. It now reads the current Gemini UI: a "PRO"/"ULTRA" badge means `pro`, a visible "Upgrade" button means `free`, and neither means `unknown`. It re-checks after the page hydrates.
  - Every email report overwrote the account entry and wiped its tier. Account updates now merge and keep the known tier (reset only if a different account appears on that slot).
  - The Pro check only ran when no slot was given, and the web app always sends one. The caller's slot is now only a tie-break hint.

### Changed
- **Pro-first routing (Gemini)**: idle Pro account, then busy Pro (queues on its own tab), then unknown, then Free. Quota-exhausted slots are skipped, ties follow the Settings priority order, and an explicit `preferredEmail` is always honored. Batch (`multi`) mode lets idle accounts beat a busy Pro. Each choice is logged as `ACCOUNT_SELECTED` with every account's tier.
- **Manual override**: `"proEmails": ["you@gmail.com"]` in `mythic_project.json` (MCP), and a Pro/Free/Auto tier button on each Gemini account row in Settings (web app). Overrides beat detection and persist in the extension.

---

## [1.6.9] — 2026-11-22 *(BEI Extension v1.6.0)*

### Fixed
- **Duplicate / late prompts**: when the server timed out or cancelled a job it never told the extension, so the job stayed queued and ran minutes later on another tab. The server now sends `CANCEL_GENERATION` on timeout, includes its pending job ids in every `pong`, and the extension drops any queued or running job the server no longer waits for.
- **Blind retries**: the web client re-sent the same prompt up to 3 times on any HTTP error. It now retries only on network failures, and "rescue" fetches target its own job id instead of returning the previous job's image.
- **Cancel killed every tab**: cancelling one job broadcast "stop" to all Gemini/ChatGPT tabs, and aborting in the UI cancelled all jobs. Cancels now target one job (client-supplied job id) on its own tab.
- **Wrong account tab**: when no tab matched the account slot, the extension reused the active or first Gemini tab of another account. Matching is now strict per slot.
- **Minimized Chrome stalls**: visibility spoofing moved into the page's MAIN world (`page_visibility.js`), `requestAnimationFrame` falls back to timers while hidden, worker tabs are marked non-discardable, and a local WebRTC channel is held during jobs to skip Chrome's intensive timer throttling.
- **ChatGPT opening unexpectedly**: clicking a ChatGPT account row in Settings no longer switches the engine target; audit logs now record the job `target` and `source`.
- **Timeout accounting**: the server timer starts when a job actually starts on a tab (not while it waits in the queue), with a 3-minute inactivity window and a hard cap instead of a 10-minute reset on every progress ping.

### Changed
- **Per-tab queues**: every BEI tab is an independent worker with its own queue and chat. A job goes to exactly one tab of the chosen account (least loaded, then same project). Tabs on the same account run in parallel; closing a tab re-routes its waiting jobs.
- **Automatic new chat**: jobs carry a `projectId`. A tab switching to a different project always starts a new chat. Within the same project it starts a new chat after a safety refusal, a stuck/timed-out generation, 2 bad results in a row, the same prompt sent a 3rd time, 12 turns, 45 min idle, an aspect-ratio change, or when the tab was moved to another conversation. The decision and reason appear in the audit log and result metadata.

---

## [1.6.8] — 2026-11-20 *(BEI Extension v1.5.9)*

### Fixed
- **Subscribed / Paid Tier Account Prioritization**:
  - Removed default fallback of `accountSlot: 0` in `src/mcp/index.ts` and `src/server/beiBridge.ts` when no slot is explicitly requested. This allows `background.js` to automatically prioritize accounts with active Pro / Gemini Advanced subscriptions.
  - Enabled support for `preferredEmail` and `preferredSlot` in `mythic_project.json` to lock generations to user-selected subscription accounts.
  - Added auto-failover when an account slot reaches daily or quota rate limits: automatically blacklists exhausted slots for 30 minutes and redirects jobs to healthy subscribed accounts.
  - Added new quota exhaustion pattern matches (`as soon as your limit resets`, `until your limit resets`, `limit resets`) to `GEMINI_RATE_LIMIT_PATTERNS`.
- **Tab Proliferation & Rapid Switching Elimination**:
  - Relaxed tab matching logic in `background.js`: any active tab on `gemini.google.com` matching the account slot is now reused directly instead of spawning redundant tabs.
  - Disabled focus stealing (`bringTabToFront: false` by default) so background tab operations run completely silently without interrupting user activity.
- **Aspect Ratio & Image Upload Sequencing**:
  - Fixed race condition in `gemini_content.js`: reference image attachments are now uploaded and allowed to settle in Angular's DOM *before* native "Create image" mode and aspect ratio are selected.
  - Fixed aspect ratio reset caused by Angular rebuilding the composer container after file upload.

---

## [1.6.7] — 2026-11-17 *(BEI Extension v1.5.8)*

### Fixed
- **Dropdown Menu Blocking & "auto" Quality Loop**:
  - `selectNativeModelQuality` in `gemini_content.js` now immediately returns when `targetQuality === 'auto'` or `'default'`, avoiding searching for non-existent "auto" menu items that left dropdown overlays open.
  - Added Escape key dispatch and overlay backdrop dismissal to guarantee menus never stay open or obstruct the composer input.
- **Multilingual & Russian UI Support**:
  - Added Russian selectors and patterns (`Отправить`, `Остановить`, `Стоп`) to `SEND_BUTTON_SELECTORS`, `STOP_BUTTON_SELECTORS`, `isStopButtonElement`, and send candidate scanners.
  - Added Russian refusal, cancellation, and quota/rate limit regex patterns (`не удалось создать`, `генерация остановлена`, `достигнут дневной лимит`).
- **`same_chat` Multi-Tab Isolation & Thread Preservation**:
  - Fixed `chatSessionMode === 'same_chat'` tab matching in `background.js`: if a tab is not in the BEI tab group, it now gracefully falls back to available Gemini/ChatGPT tabs rather than triggering `chrome.tabs.create()` on every single turn.
  - Content script `executePrompt` now strictly preserves existing conversation threads when `chatSessionMode === 'same_chat'`, only resetting via "New Chat" when explicitly requested (`new_chat`).
  - Parameterized `chatSessionMode` end-to-end across `beiBridge.ts`, `background.js`, and `gemini_content.js`.
- **Persistent Session & Audit Logging**:
  - BEI Bridge now creates and persists structured session JSON files under `logs/sessions/${jobId}.json` for every generation job (tracking status, timestamps, prompt, accounts, errors, steps).
  - Appended human-readable audit lines to both system Documents and project-local `logs/bei_session_audit.log`.
  - Added extension-side local storage logging (`chrome.storage.local['bei_recent_logs']`) capturing up to 200 recent events.

---

## [1.6.6] — 2026-11-17 *(BEI Extension v1.5.7)*

### Fixed
- **Duplicate Image Upload Prevention**:
  - Gated file attachment in `gemini_content.js`: file input assignment now waits for chip verification before considering fallbacks, completely preventing duplicate attachment issues where file input, HTML5 drag-and-drop, and clipboard paste were previously executed together unconditionally.
  - Eliminated redundant progress event broadcasts for reference image uploads.
  - Added dedicated `'PING'` message handler in both Gemini and ChatGPT content scripts to prevent false unresponsiveness detections and redundant script re-injections.
- **Tab Reuse & "New Chat" Navigation**:
  - Fixed tab discovery in `background.js` where `isCleanComposerTab` requirement previously disqualified existing conversation tabs from reuse, causing unnecessary browser tab spawning.
  - When `chatSessionMode === 'new_chat'` is requested, existing tabs for the target account slot are now properly reused and navigated to the clean `/app` entrypoint rather than opening a brand-new tab.
- **Stall Watchdog & Automatic Stop-and-Retry**:
  - Replaced the hardcoded 900s (15-minute) timeout floor with a responsive 150s default ceiling in `beiBridge.ts` and `beiService.ts`.
  - Added an active stall watchdog in `gemini_content.js` that detects when Gemini is stuck with no output for >60s.
  - Automatically clicks the native Stop button, clears the composer, and performs an automated retry (attempt 2/2) in a fresh composer instead of hanging indefinitely.
  - Bound all polling intervals to a tracked global reference (`window.__MYTHIC_BEI_ACTIVE_INTERVAL__`) to prevent orphaned zombie timer loops from continuing in the background after cancellation or retry.

---

## [1.6.2] — 2026-10-16 *(BEI Extension v1.5.3)*

### Fixed
- **Launcher Resilience & Crash Recovery (`run.bat`)**:
  - Enforced project directory anchoring (`cd /d "%~dp0"`) preventing script execution in arbitrary directories (Desktop, System32) when triggered by shortcuts or browser protocols.
  - Added automated cleanup of stale zombie Node processes holding ports `3488` and `58925` prior to server start, eliminating fatal `EADDRINUSE` crashes and permanent pauses.
  - Replaced fragile `%ERRORLEVEL%` checks and interactive installation prompts with automated multi-path Node & npm detection.
  - Replaced blind `timeout /t 3` with active health polling, opening the browser only after `http://localhost:3488` responds with HTTP 200.
- **1-Click Localhost Launcher in Chrome Extension**:
  - Upgraded "Launch MythicFrame Studio (3488)" button to probe server status before opening.
  - Automatically triggers server start via registered `mythicframe://` OS protocol if the backend is offline.
  - Displays real-time startup feedback (`Starting Server...`) and polls localhost health until the Studio UI is ready, eliminating dead `ERR_CONNECTION_REFUSED` tabs.
  - Automatically reuses and focuses existing Studio tabs when the server is already active.

---

## [1.6.1] — 2026-10-11 *(BEI Extension v1.5.2)*

### Added
- **Automated Gemini Library Failover Protocol**:
  - Implemented automatic asset recovery from `gemini.google.com/*/library` when DOM chat extraction stalls or fails.
  - Upgrades discovered thumbnails to full-fidelity master URLs (`=s0`/`=s2048`) and exposes `mythic_fetch_library_assets` tool for AI agents.
- **Tab Group Deduplication & Cross-Window Reuse**:
  - Global query across all Chrome windows to detect and reuse existing `"MythicFrame BEI"` tab groups, preventing duplicate group proliferation on service worker wake-up.
  - Set default tab mode to `same_window_group` in MCP client and bridge server.
- **13 Ordered Shot-Distance Framing Presets**:
  - Added full cinematography shot hierarchy (from `extreme_close_up` ECU through `very_wide_shot` VWS) with short codes, descriptions, and prompt token injection in character helper and MCP tools.
- **Auto-Execute Generation Mode**:
  - Added `autoExecuteGeneration` setting in `mythic_project.json` for seamless AI agent image generation without pre-confirmation halts.
- **Chat Session Mode Continuity (1 Session = 1 Chat)**:
  - Enabled conversation thread reuse (`same_chat`) by default in BEI background worker and bridge server, preventing repetitive new chat spawning and sidebar flooding.
  - Retains active conversation paths (`/app/<chat_id>`) without reloading when generation jobs are submitted.
- **Strict In-Order Composer Sequencing and Anti-Race Stabilization**:
  - Enforced strict execution order in Gemini content script: Tool Tag ('Create image') -> Aspect Ratio -> Reference Image Upload with progress stabilization -> Prompt Text -> Pre-send Verification -> Send dispatch.
  - Added stabilization timeouts (600ms post-tag, 350ms post-ratio, 800ms post-upload, 450ms post-text) to ensure Angular and Material UI listeners settle.
- **Active Tab Anti-Throttling**:
  - Automatically activates the target Gemini/ChatGPT tab within its window (`chrome.tabs.update(tabId, { active: true })`) during job execution, preventing Chromium background timer/mutation observer freezing.
  - Added `mythic_set_active_tab` MCP tool and `/api/bei/set-active-tab` endpoint.
- **Windows Browser Auto-Launch**:
  - Automatically locates and launches Google Chrome if no extension socket is connected when generation or tab commands arrive.

---

## [1.6.0] — 2026-10-11 *(BEI Extension v1.5.0)*

### Added
- **Gemini Full-Size 2K Master Interception Pipeline**:
  - Injected MAIN-world `page_hook.js` at `document_start` to intercept Gemini's native 2K master blob generated upon clicking Download.
  - Converts full-resolution master Blob in-memory via `FileReader` and delivers it to MythicFrame via window messaging, eliminating low-resolution preview thumbnail downgrades.
  - Suppressed duplicate browser disk downloads once master bytes are confirmed.
  - Added background worker cleanup listener for direct-URL downloads with `downloads` permission.
  - Added automated fallback safety net in `beiClient.ts` to move downloaded master assets from OS Downloads directly into `outputs/bei/`.
  - Added exact file size reporting in MCP server responses.

---

## [1.5.9] — 2026-10-10 *(BEI Extension v1.4.1)*

### Added
- **Multi-Account / Multi-Tab Dispatch Mode**: Automatic parallel tab routing when an account slot is busy:
  - Intelligently dispatches queued and batch generation requests across idle logged-in Google account slots (`/u/0` - `/u/3`).
  - Added user preference toggles (`Single Account` vs `Multi-Account Parallel Tabs`) and prompting preference (`Remember Choice` vs `Ask on Each One`).
- **Settings Page Tabbed Layout Refactoring**: Losslessly refactored the cluttered monolithic `Settings.tsx` into 3 clean top-level tabs (`AI Generation Engines`, `Game Context`, and `Google Drive`), maintaining 100% feature and callback parity.
- **Settings Introspection MCP Tool**: Added `mythic_get_settings` tool to query active BEI configuration, connected tabs, and logged-in account slots on demand.
- **In-App Dialog Engine**: Complete replacement of all browser-native `alert()`, `confirm()`, and `prompt()` popups across the entire codebase with the dark glassmorphic `<InAppDialogModal />` component and `dialogService.ts`.
- **Biomechanical Pose Constraints & Motional Ranges**: Introduced `src/utils/poseConstraints.ts` providing realistic bone length limits, natural elbow/knee angles, canvas boundary clamps (`[3%, 97%]`), and 2-bone analytical IK solver for wrists and ankles.
- **Zero-Latency Pose Studio Dragging**: Dragging joints now renders smoothly at native monitor refresh rates (60–144 FPS) using `requestAnimationFrame` and local joint state, eliminating global re-render bottlenecks and fixing the red "not-allowed" cursor by preventing native browser element drag.

### Changed
- **BEI Chrome Extension**: Bumped version to `v1.4.1` in `manifest.json`, `beiBridge.ts`, and `INSTALLATION_AND_USAGE_GUIDE.md`.
- **Extension Background Worker**: `EXECUTE_PROMPT` in `background.js` checks `dispatchMode === 'multi'` and selects idle tabs among active Google slots if the primary tab is generating.

---

## [1.5.8] — 2026-10-10 *(BEI Extension v1.4.0)*

### Added
- **BEI Image Download Quality Control**: Multi-tier image extraction system across UI (`Settings.tsx`), MCP tools, and BEI extension:
  - `ultra_original`: Direct extraction of the original master uncompressed asset (`=s0` / `=d` full-resolution master without compression loss).
  - `high`: Upgraded 2K web asset extraction (`=s2048`).
  - `standard`: Fast in-chat viewport preview resolution capture (`=s1024`).
- **AI Agent Quality Prompting Preference**: Toggle in Settings for `Remember Choice` vs `Ask on Each One` during AI agent generation conversations.
- **MCP Quality Schemas**: Updated `mythic_bei_generate` and `mythic_smart_generate` tool schemas to accept the `quality` parameter.
- **Contributor Guidelines**: Added rule in `CONTRIBUTING.md` enforcing extension version bumps and changelog updates whenever modifying `bei-extension/`.
- **Cross-Platform Launcher**: 1-click automated setup and launcher scripts for Windows (`launch.bat`) and Linux/macOS (`launch.sh`).

### Changed
- **BEI Chrome Extension**: Bumped version to `v1.4.0` in `manifest.json`, `beiBridge.ts`, and `INSTALLATION_AND_USAGE_GUIDE.md`.
- **In-Page Extraction Pipeline**: Updated `protocol.js` and `gemini_content.js` to prioritize direct authenticated high-res blob fetching instead of downsampled viewport canvas captures.
- **Dynamic MCP Root Resolution**: `beiClient.ts` now dynamically resolves project root cross-platform.

---

## [1.5.7] — 2026-10-10 *(BEI Extension v1.3.6)*

### Added
- **Account Priority Queue & Auto-Failover**: Drag-and-drop / ordered account failover hierarchy across Google accounts and ChatGPT sessions upon quota exhaustion.
- **Fake Active Mode & Dedicated Window Grouping**: Eliminates background tab throttling by keeping Chrome tabs in dedicated active window groups.
- **Extension Reload Endpoint**: Added `RELOAD_EXTENSION` endpoint and command handler on bridge port `58925`.

### Changed
- Defaulted BEI tab grouping to dedicated window group mode.
- Improved README with comprehensive architecture index and account failover guides.

---

## [1.5.6] — 2026-10-10 *(BEI Extension v1.3.5)*

### Added
- **Auto-Retry & Refetch**: Automatic retry and recovery loops for stalled generation jobs.
- **Universal Modal Dismiss**: Automatic dismissal of Gemini/ChatGPT consent dialogs and promotional popups.
- **Job Context Retention**: Preserved job context across intermittent network disconnects.

### Fixed
- Eliminated text false-positives and prioritized immediate harvesting of completed images in `gemini_content.js`.
- Standardized request body parsing in `beiBridge.ts`.

---

## [1.5.5] — 2026-10-10 *(BEI Extension v1.3.3)*

### Added
- **Payload Diagnostics Modal**: Interactive telemetry modal in UI to inspect live BEI payload transfer, timing, and Base64 conversion status.
- **Auto-Sync on Connect**: Auto-sync tabs and accounts immediately upon bridge connection and status query.
- **System Turn-Off / Quit**: Graceful shutdown API and UI buttons in Dashboard header and Sidebar.

### Fixed
- Fixed ServiceWorker `FileReader` crash in `background.js` by delegating binary blob conversions to content scripts.
- Resolved image retrieval failures by implementing multi-stage payload status tracking.

---

## [1.5.4] — 2026-10-10 *(BEI Extension v1.3.2)*

### Added
- Immediate tab grouping and foreground window focus synchronization.
- Multi-slot dynamic account detection for Google accounts `/u/0` through `/u/3`.

---

## [1.5.3] — 2026-10-10

### Added
- **Animation Strip Studio**: Dedicated animation strip timeline and sequence preview workspace.
- **Zip Batch Updates**: Export and batch management of character sprite sheets and animation frames.
- **Adaptive Wait & Progress Heartbeats**: Eliminated premature timeouts with real-time generation heartbeat monitoring.

---

## [1.5.1] — 2026-10-09

### Added
- **MCP Bridge Tools**: Added `mythic_bei_generate`, `mythic_smart_generate`, and AI skills (`mf-bei`, `mf-gen`).
- **Incognito / Streamer Mode**: Privacy masking for Google account email addresses during recordings/streams.
- **Visual "Create Image" Tag Injection**: Native composer tagging in Gemini Web to force Imagen mode.

### Fixed
- Reference image leakage between consecutive generation prompts.
- Upward reference drawer and UI decluttering on AI engine selector card.

---

## [1.5.0] — 2026-10-09 *(BEI Initial Release)*

### Added
- **BEI (Browser Extension Interface)**: Initial release bridging authenticated Gemini Web (`gemini.google.com`) and ChatGPT Web (`chatgpt.com`) sessions into MythicFrame with zero API keys.
- **Multi-Account Rotation**: Automatic slot rotation across logged-in Google sessions.
- **Local Bridge**: Dedicated WebSocket & HTTP bridge running on port `58925`.
- **PolyForm Noncommercial License**: Formalized non-commercial licensing.

---

## [1.4.1] — 2026-05-27
- Studio canvas optimizations and UI layout refinements.
- Base generative asset pipeline and export workflows.

---

## [0.8.2-beta] — 2025-12-26
- Gacha card canvas, illustration generator, and custom prompt templates.
- Multi-engine provider infrastructure (Google Gemini API & Pollinations).

---

## [0.4.2] — 2025-12-08
- Initial prototype release of MythicFrame 2D asset studio.
