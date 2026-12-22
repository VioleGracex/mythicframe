/**
 * MythicFrame BEI Bridge - Service Worker (background.js)
 * Connects to MythicFrame BEI Bridge on unique port 58925 (ws://127.0.0.1:58925/ws)
 * Communicates with authenticated browser tabs (Gemini Web & ChatGPT Web).
 * Features:
 * - Silent background tab opening (active: false) without stealing focus or switching tabs
 * - Automatic Google account email discovery from session & all page frames
 * - Direct programmatic script execution fallback (100% eliminates "Receiving end does not exist")
 * - Real-time accounts sync to MythicFrame Studio Dropdown
 * - Local project directory management and storage persistence
 */

const BRIDGE_WS_URL = "ws://127.0.0.1:58925/ws";
const BRIDGE_API_BASE = "http://127.0.0.1:58925/api/bei";
const DEFAULT_PROJECT_DIR = "";

try {
  importScripts("scripts/protocol.js", "scripts/key_color.js");
} catch (e) {
  console.debug("[MythicFrame BEI Worker] importScripts notice:", e);
}

const protocol = globalThis.__MYTHIC_BEI__ || {
  upgradeToHighResUrl: (url) => {
    if (!url || typeof url !== 'string') return url;
    if (url.includes('googleusercontent.com') || url.includes('gstatic.com') || url.includes('photos.google.com')) {
      if (/=[swh]\d+/i.test(url) || /=w\d+-h\d+/i.test(url)) {
        return url.replace(/=(?:s\d+|w\d+-h\d+|w\d+|h\d+)(?:-[a-zA-Z0-9_-]+)*(?=[?&#]|$)/i, '=s2048');
      }
    }
    return url;
  }
};

let ws = null;
let reconnectTimer = null;
let heartbeatTimer = null;
const activeJobs = new Map(); // jobId -> { tabId, target, prompt, accountSlot }
const busyTabs = new Set(); // tabId -> boolean (strictly locked while job is running)
const tabEmailsCache = new Map(); // tabId -> email string
const knownGoogleAccounts = new Map(); // slot -> { slot, email, name, tier }
const tabChatHistory = new Map(); // tabId -> { chatName, chatUrl, conversationId, target, accountSlot, updatedAt }
const inFlightTabCreations = new Map(); // target:slot -> Promise<tabId>
const pendingFullSizeCaptures = new Map(); // jobId -> { resolve, timer } for native 2K Download capture
let lastGeminiDownloadId = null;           // most recent Gemini image download observed while a capture was armed
let lastGeminiDownloadAt = 0;
const removeWhenComplete = new Set();      // download ids to delete from disk once they finish
// ─── ACCOUNT LIMIT COOLDOWNS ─────────────────────────────────────────────────
// Keyed by account email (slots can shift between accounts) and persisted, so a limited account
// stays skipped across service-worker restarts. Default 3h for a real limit reply; re-hitting the
// limit within 10 min of a cooldown ending doubles it (max 12h). Transient "try again later" = 10 min.
const accountLimits = new Map(); // key -> { until, durationMs, kind, text, slot, email, at }
// Non-limit failures per account (stuck, lost after reload, text-only). A success clears them.
// An account that keeps failing is skipped, even when a caller names it, so retries stop landing on it.
const slotFailures = new Map(); // limitKey -> number[] (timestamps)
const UNHEALTHY_WINDOW_MS = 30 * 60 * 1000;
const UNHEALTHY_THRESHOLD = 2;
const UNHEALTHY_FAILURE_RE = /Generation stuck with no output|Prompt not found in the chat after tab reload|completed response with text instead of an image|timed out/i;
// Used only when Gemini's reply gives no reset time. Kept short: a guessed limit is rechecked
// (the account gets a probe job) instead of blocking a working account for hours.
const LIMIT_DEFAULT_MS = 30 * 60000;
const LIMIT_GUESS_MAX_MS = 3 * 3600000;
const LIMIT_TRANSIENT_MS = 10 * 60000;
const LIMIT_MAX_MS = 12 * 3600000;
const LIMIT_REHIT_WINDOW_MS = 10 * 60000;

function limitKey(target, slot) {
  const email = target === 'gemini' ? (knownGoogleAccounts.get(slot)?.email || '') : '';
  return email ? `${target}:${email.toLowerCase()}` : `${target}:slot:${slot}`;
}

function persistAccountLimits() {
  try { chrome.storage.local.set({ mythicAccountLimits: Array.from(accountLimits.entries()) }); } catch (e) {}
}

try {
  chrome.storage.local.get(['mythicAccountLimits'], (res) => {
    if (res && Array.isArray(res.mythicAccountLimits)) {
      for (const [k, v] of res.mythicAccountLimits) {
        if (v && v.until && Date.now() - v.until < 24 * 3600000 && !accountLimits.has(k)) {
          // Older builds stored a 3h+ guess: cap guessed limits to the current default.
          if (!v.parsed && v.at && v.until > v.at + LIMIT_DEFAULT_MS) v.until = v.at + LIMIT_DEFAULT_MS;
          accountLimits.set(k, v);
        }
      }
    }
  });
} catch (e) {}

/** Reads a reset time out of Gemini's limit text ("resets in 2 hours", "at 4:30 PM"). Returns ms from now, or null. */
function parseLimitReset(text, now = Date.now()) {
  const full = String(text || '').toLowerCase();
  // Read the part that talks about the reset so unrelated numbers in the reply don't match.
  const at = full.search(/reset|after|available again|try again|сброс|через/);
  const t = at >= 0 ? full.slice(at) : full;
  let m = t.match(/(?:in|через)\s+(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|час\S*|minutes?|mins?|m|мин\S*)(?![a-zа-я])/);
  if (m) {
    const n = parseFloat(m[1]);
    const ms = /^(h|ч)/.test(m[2]) ? n * 3600000 : n * 60000;
    if (ms > 0 && ms <= LIMIT_MAX_MS * 2) return ms;
  }
  const MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const dm = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/);
  m = t.match(/(\d{1,2}):(\d{2})\s*(am|pm)?/) || t.match(/\bat\s+(\d{1,2})()\s*(am|pm)\b/);
  if (m) {
    let h = parseInt(m[1], 10);
    const min = parseInt(m[2] || '0', 10);
    if (m[3] === 'pm' && h < 12) h += 12;
    if (m[3] === 'am' && h === 12) h = 0;
    if (h < 24 && min < 60) {
      const d = new Date(now);
      d.setHours(h, min, 0, 0);
      if (dm) {
        d.setMonth(MONTHS.indexOf(dm[1]), parseInt(dm[2], 10));
        if (d.getTime() <= now) d.setFullYear(d.getFullYear() + 1);
      } else {
        if (/tomorrow|завтра/.test(t)) d.setDate(d.getDate() + 1);
        if (d.getTime() <= now) d.setDate(d.getDate() + 1);
      }
      const ms = d.getTime() - now;
      if (ms > 0 && ms <= 8 * 24 * 3600000) return ms;
    }
  }
  return null;
}

function classifyLimit(text) {
  const t = String(text || '');
  if (/limit reached\W+resets|limit resets|reached your (daily |image |usage )?limit|(daily|usage|image generation) limit reached|exceeded your (limit|quota)|hit your limit|create more images|дневной лимит|лимит исчерпан/i.test(t)) return 'hard';
  return 'transient';
}

function formatDuration(ms) {
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

/** Marks the account on this slot as limited. Returns the cooldown entry. */
function markSlotExhausted(target, slot, info = {}) {
  const now = Date.now();
  const key = limitKey(target, slot);
  const prev = accountLimits.get(key);
  const kind = info.kind || classifyLimit(info.text);
  let durationMs = kind === 'hard' ? LIMIT_DEFAULT_MS : LIMIT_TRANSIENT_MS;
  const parsed = kind === 'hard' ? parseLimitReset(info.text, now) : null;
  if (parsed) {
    durationMs = parsed;
  } else if (kind === 'hard' && prev && !prev.parsed && prev.until <= now && now - prev.until < LIMIT_REHIT_WINDOW_MS) {
    // A probe after a guessed cooldown hit the limit again: wait longer next time (max 3h).
    durationMs = Math.min(LIMIT_GUESS_MAX_MS, Math.max(LIMIT_DEFAULT_MS, (prev.durationMs || LIMIT_DEFAULT_MS) * 2));
  }
  // Gemini's own reset time wins; only a guess is never allowed to shorten an active limit.
  if (!parsed && prev && prev.until > now && prev.until > now + durationMs) durationMs = prev.until - now;
  const email = target === 'gemini' ? (knownGoogleAccounts.get(slot)?.email || '') : '';
  const entry = { until: now + durationMs, durationMs, kind, parsed: Boolean(parsed), text: String(info.text || '').slice(0, 200), slot, email, at: now };
  accountLimits.set(key, entry);
  persistAccountLimits();
  emitAuditLog('ACCOUNT_LIMIT', `${target} slot ${slot} (${maskEmail(email) || 'unknown account'}) hit its ${kind === 'hard' ? 'image limit' : 'rate limit'}; skipped for ${formatDuration(durationMs)}${parsed ? ' (reset time from Gemini)' : ' (no reset time in reply; guessed, will recheck)'}`, {
    target, accountSlot: slot, email: maskEmail(email)
  });
  pushTabsList();
  return entry;
}

/** The account produced an image: drop its active limit (it was wrong or has reset). */
function clearLimitOnSuccess(target, slot) {
  if (target === 'gemini') applySlotAuth(slot, 'signed_in');
  const key = limitKey(target, slot);
  const e = accountLimits.get(key);
  if (!e || e.until <= Date.now()) return;
  accountLimits.set(key, { ...e, until: Date.now() - 1 });
  persistAccountLimits();
  emitAuditLog('ACCOUNT_LIMIT_CLEARED', `${target} slot ${slot} (${maskEmail(e.email) || 'unknown account'}) generated an image; limit cleared`, { target, accountSlot: slot });
  pushTabsList();
}

/** True when the limit on this slot is only a guess (no reset time from Gemini). */
function isSlotLimitGuessed(target, slot) {
  const e = accountLimits.get(limitKey(target, slot));
  return Boolean(e && e.until > Date.now() && !e.parsed);
}

/** Timestamp until which the account on this slot is limited, or 0. */
function getSlotLimitUntil(target, slot) {
  const e = accountLimits.get(limitKey(target, slot));
  return e && e.until > Date.now() ? e.until : 0;
}

function isSlotExhausted(target, slot) {
  return getSlotLimitUntil(target, slot) > 0;
}

function recentSlotFailures(target, slot) {
  const key = limitKey(target, slot);
  const recent = (slotFailures.get(key) || []).filter(t => Date.now() - t < UNHEALTHY_WINDOW_MS);
  slotFailures.set(key, recent);
  return recent.length;
}

/** Records a stuck / lost / text-only failure; returns the recent count for this account. */
function recordSlotFailure(target, slot) {
  const key = limitKey(target, slot);
  slotFailures.set(key, [...(slotFailures.get(key) || []), Date.now()]);
  return recentSlotFailures(target, slot);
}

function clearSlotFailures(target, slot) {
  slotFailures.delete(limitKey(target, slot));
}

function isSlotUnhealthy(target, slot) {
  return recentSlotFailures(target, slot) >= UNHEALTHY_THRESHOLD;
}

/** Per-request reroute policy: allowReroute:false or an allowedSlots list keeps the job on the caller's accounts. */
function rerouteAllowed(job, slot) {
  if (!job || job.allowReroute === false) return false;
  return !Array.isArray(job.allowedSlots) || job.allowedSlots.length === 0 || job.allowedSlots.includes(slot);
}

/** Copy of a finished job for a single retry on another account slot. */
function buildRerouteJob(job, jobId, slot) {
  return {
    jobId, target: job.target, prompt: job.prompt, fullPrompt: job.fullPrompt, aspectRatio: job.aspectRatio,
    modelQuality: job.modelQuality, accountSlot: slot, timeoutSeconds: job.timeoutSeconds, images: job.images || [],
    tabMode: job.tabMode, bringTabToFront: job.bringTabToFront, chatSessionMode: job.chatSessionMode || 'new_chat',
    tabSessionId: job.tabSessionId, quality: job.quality, dispatchMode: job.dispatchMode, mode: job.mode || 'image', projectId: job.projectId || 'default',
    source: job.source, receivedAt: job.receivedAt || Date.now(), deadline: Date.now() + 30 * 60 * 1000, limitRerouted: true,
    allowReroute: job.allowReroute, allowedSlots: job.allowedSlots, resolution: job.resolution, format: job.format
  };
}

/** Earliest reset among limited accounts of a target (ms timestamp), or 0. */
function soonestLimitReset(target) {
  let best = 0;
  for (const [k, e] of accountLimits) {
    if (k.startsWith(`${target}:`) && e.until > Date.now() && (!best || e.until < best)) best = e.until;
  }
  return best;
}

function clearAccountLimit(target, { email, slot } = {}) {
  let cleared = 0;
  for (const [k, e] of Array.from(accountLimits.entries())) {
    if (!k.startsWith(`${target}:`)) continue;
    const byEmail = email && e.email && e.email.toLowerCase() === String(email).toLowerCase();
    const bySlot = slot !== undefined && slot !== null && e.slot === slot && (!email || !e.email);
    if (byEmail || bySlot || (!email && (slot === undefined || slot === null))) {
      // keep it as expired so a quick re-hit still doubles the next cooldown
      accountLimits.set(k, { ...e, until: Date.now() - 1 });
      cleared++;
    }
  }
  if (cleared) {
    persistAccountLimits();
    emitAuditLog('ACCOUNT_LIMIT_CLEARED', `Cleared ${cleared} account limit(s) manually`, { target });
    pushTabsList();
  }
  return cleared;
}

/** Pushes the tab list (with limitedUntil) so Settings shows the timer without waiting for a rescan. */
function pushTabsList() {
  discoverTabs().then(tabs => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "tabs_list", data: { tabs, accounts: Array.from(knownGoogleAccounts.values()) } }));
    }
  }).catch(() => {});
}

// ─── SIGNED-OUT ACCOUNTS ───
// Stored on the account record (signedOut, authAt), so it survives restarts and reaches the bridge.
function isSlotSignedOut(slot) {
  return Boolean(knownGoogleAccounts.get(slot)?.signedOut);
}

/**
 * Records what a Gemini page showed for a slot. `at` is when that page was loaded: an older tab must not
 * overrule a newer one (a stale tab keeps its old look after a login or logout elsewhere).
 */
function applySlotAuth(slot, authState, at = Date.now()) {
  if (authState !== 'signed_out' && authState !== 'signed_in') return;
  const prev = knownGoogleAccounts.get(slot);
  if (prev && prev.authAt && at < prev.authAt) return;
  const signedOut = authState === 'signed_out';
  if (!prev && !signedOut) return; // the email report creates the record
  const changed = Boolean(prev?.signedOut) !== signedOut;
  knownGoogleAccounts.set(slot, { ...(prev || { slot, email: '', name: '', tier: 'unknown' }), signedOut, authAt: at });
  if (!changed) return;
  persistKnownAccounts();
  emitAuditLog(signedOut ? 'ACCOUNT_SIGNED_OUT' : 'ACCOUNT_SIGNED_IN', signedOut
    ? `${describeSlot(slot)} is signed out; skipped until it is logged in again`
    : `${describeSlot(slot)} is signed in again`, { target: 'gemini', accountSlot: slot, email: maskEmail(prev?.email) });
  pushTabsList();
}

function describeSlot(slot) {
  const email = knownGoogleAccounts.get(slot)?.email;
  return `slot ${slot}${email ? ` (${maskEmail(email)})` : ''}`;
}

function signedOutMessage(slot) {
  return `Google account on ${describeSlot(slot)} is signed out; log in again at https://gemini.google.com/u/${slot}/app`;
}

/** Reads the sign-in state from the tab itself and records it. Returns 'signed_out' | 'signed_in' | 'unknown'. */
async function checkTabAuth(tabId, slot) {
  const resp = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 1500);
    try {
      chrome.tabs.sendMessage(tabId, { action: 'GET_AUTH_STATE' }, (r) => {
        clearTimeout(timer);
        resolve(chrome.runtime.lastError ? null : r);
      });
    } catch (e) { clearTimeout(timer); resolve(null); }
  });
  const state = resp?.authState || 'unknown';
  applySlotAuth(slot, state, resp?.loadedAt);
  return state;
}

/** Same check for a tab that is about to run a job. Reloads a stale signed-out page once before believing it. */
async function isWorkerTabSignedOut(tabId, slot) {
  const redirected = async () => {
    try { return /^https:\/\/accounts\.google\.com\//i.test((await chrome.tabs.get(tabId)).url || ''); } catch (e) { return false; }
  };
  if (await redirected()) { applySlotAuth(slot, 'signed_out'); return true; }
  if (await checkTabAuth(tabId, slot) !== 'signed_out') return false;
  if (isSlotSignedOut(slot)) return true;
  // A newer page showed this account signed in, so this tab is just old.
  try {
    await chrome.tabs.reload(tabId);
    await waitForTabReady(tabId, 15000);
    await ensureContentScriptInjected(tabId, 'gemini');
  } catch (e) {}
  if (await redirected()) { applySlotAuth(slot, 'signed_out'); return true; }
  return await checkTabAuth(tabId, slot) === 'signed_out';
}

/** Tab for a text/editor job on a signed-in account; moves to another account when canSwitch. */
async function findSignedInTab(target, slot, tabMode, bringTabToFront, canSwitch) {
  let s = slot;
  // Every signed-out slot gets marked and is never offered again, so this ends.
  for (;;) {
    if (target !== 'gemini') return { tabId: await findOrCreateTab(target, s, tabMode, bringTabToFront, 'same_chat'), slot: s };
    if (!isSlotSignedOut(s)) {
      const tabId = await findOrCreateTab(target, s, tabMode, bringTabToFront, 'same_chat');
      if (!tabId || !(await isWorkerTabSignedOut(tabId, s))) return { tabId, slot: s };
      applySlotAuth(s, 'signed_out');
    }
    const next = canSwitch ? chooseGeminiAccount(s, 'single', s) : null;
    if (!next) throw new Error(signedOutMessage(s));
    s = next.slot;
  }
}

/** Moves a job off a signed-out account, or fails it with the reason. */
function moveJobOffSignedOutSlot(job, slot) {
  const choice = job.allowReroute === false ? null : chooseGeminiAccount(slot, job.dispatchMode, slot, job.allowedSlots);
  if (!choice) {
    const why = job.allowReroute === false ? 'Rerouting is off for this job.'
      : (job.allowedSlots?.length ? 'No other allowed account is available.' : allLimitedMessage('gemini'));
    sendToBridge({ type: 'GENERATION_FAILED', data: { jobId: job.jobId, error: `${signedOutMessage(slot)}. Prompt was not sent. ${why}` } });
    return;
  }
  emitAuditLog('JOB_REROUTED_SIGNED_OUT', `Job ${job.jobId}: ${describeSlot(slot)} is signed out; moving to slot ${choice.slot} (${choice.reason})`, {
    jobId: job.jobId, target: 'gemini', accountSlot: choice.slot, email: maskEmail(knownGoogleAccounts.get(choice.slot)?.email)
  });
  sendToBridge({ type: 'GENERATION_PROGRESS', data: { jobId: job.jobId, step: 'rerouted', detail: `Account on slot ${slot} is signed out. Using slot ${choice.slot}...`, timestamp: Date.now() } });
  routeJobToTab({ ...job, accountSlot: choice.slot }).catch(err => {
    sendToBridge({ type: 'GENERATION_FAILED', data: { jobId: job.jobId, error: `${signedOutMessage(slot)} (moving to another account failed: ${err.message || err})` } });
  });
}

/** Moves every job still queued for a signed-out slot. */
function moveQueueOffSignedOutSlot(slot) {
  const moved = [];
  for (const [tabId, q] of tabQueues.entries()) {
    const keep = q.filter(j => !(j.target === 'gemini' && j.accountSlot === slot));
    if (keep.length === q.length) continue;
    moved.push(...q.filter(j => !keep.includes(j)));
    tabQueues.set(tabId, keep);
  }
  moved.forEach(j => moveJobOffSignedOutSlot(j, slot));
}

function allLimitedMessage(target) {
  const soon = soonestLimitReset(target);
  if (target === 'gemini') {
    const usable = Array.from(knownGoogleAccounts.values()).filter(a => a && a.email && !isEmailBlocked(a.email));
    const out = usable.filter(a => a.signedOut);
    if (out.length) {
      const list = `Signed out, log in again: ${out.map(a => describeSlot(a.slot)).join(', ')}.`;
      return out.length === usable.length ? `No Gemini account is signed in. ${list}`
        : `All signed-in Gemini accounts are at their image limit${soon ? ` (earliest reset in ${formatDuration(soon - Date.now())})` : ''}. ${list}`;
    }
  }
  return `All ${target === 'gemini' ? 'Gemini' : target} accounts are at their image limit${soon ? ` (earliest reset in ${formatDuration(soon - Date.now())})` : ''}.`;
}

// ─── ACCOUNT TIERS ───────────────────────────────────────────────────────────
// tier: 'pro' (Google AI Pro/Ultra), 'free', or 'unknown'. Manual overrides (proEmails in
// mythic_project.json, or the Pro/Free toggle in Settings) always win over page detection.
const accountTierOverrides = new Map(); // email (lowercase) -> 'pro' | 'free'
let lastAccountPriorityOrder = [];      // gemini slots in the user's Settings priority order

function normalizeTier(t) {
  const v = String(t || '').toLowerCase();
  if (v === 'pro' || v === 'advanced' || v === 'ultra') return 'pro';
  if (v === 'free' || v === 'standard') return 'free';
  return 'unknown';
}

function getAccountTier(acc) {
  if (!acc) return 'unknown';
  const email = (acc.email || '').toLowerCase();
  if (email && accountTierOverrides.has(email)) return accountTierOverrides.get(email);
  return normalizeTier(acc.tier);
}

/** Merge account info for a slot without wiping a known tier (the old code overwrote it on every email report). */
function upsertAccount(slot, info) {
  const parsed = (typeof slot === 'number') ? slot : (parseInt(slot, 10) || 0);
  const prev = knownGoogleAccounts.get(parsed);
  const sameAccount = prev && info.email && prev.email && prev.email.toLowerCase() === String(info.email).toLowerCase();
  const merged = { ...(sameAccount || !info.email ? prev : {}), ...info, slot: parsed };
  const incoming = normalizeTier(info.tier);
  if (incoming === 'unknown') {
    merged.tier = sameAccount ? normalizeTier(prev.tier) : 'unknown';
    if (sameAccount && prev.capabilities) merged.capabilities = prev.capabilities;
  } else {
    merged.tier = incoming;
  }
  const changed = !prev || prev.email !== merged.email || normalizeTier(prev.tier) !== merged.tier;
  knownGoogleAccounts.set(parsed, merged);
  if (changed) persistKnownAccounts();
  return merged;
}

function persistTierOverrides() {
  if (chrome.storage && chrome.storage.local) {
    try { chrome.storage.local.set({ mythicTierOverrides: Array.from(accountTierOverrides.entries()) }); } catch (e) {}
  }
}

function restoreTierOverrides() {
  if (chrome.storage && chrome.storage.local) {
    try {
      chrome.storage.local.get(['mythicTierOverrides'], (res) => {
        if (res && Array.isArray(res.mythicTierOverrides)) {
          for (const [email, tier] of res.mythicTierOverrides) {
            if (!accountTierOverrides.has(email)) accountTierOverrides.set(email, tier);
          }
        }
      });
    } catch (e) {}
  }
}
restoreTierOverrides();

// Local-only blocked accounts list (pushed from bridge BEI_BLOCKED_EMAILS)
let blockedEmails = new Set();

function persistBlockedEmails() {
  if (chrome.storage && chrome.storage.local) {
    try { chrome.storage.local.set({ mythicBlockedEmails: Array.from(blockedEmails) }); } catch (e) {}
  }
}

function restoreBlockedEmails() {
  if (chrome.storage && chrome.storage.local) {
    try {
      chrome.storage.local.get(['mythicBlockedEmails'], (res) => {
        if (res && Array.isArray(res.mythicBlockedEmails)) {
          for (const e of res.mythicBlockedEmails) {
            const cleaned = String(e || '').trim().toLowerCase();
            if (cleaned) blockedEmails.add(cleaned);
          }
        }
      });
    } catch (e) {}
  }
}
restoreBlockedEmails();

function applyBlockedEmails(list) {
  if (!Array.isArray(list)) return;
  const next = new Set(list.map(e => String(e || '').trim().toLowerCase()).filter(Boolean));
  const changed = next.size !== blockedEmails.size || Array.from(next).some(e => !blockedEmails.has(e));
  if (changed) {
    blockedEmails = next;
    persistBlockedEmails();
  }
}

function isEmailBlocked(email) {
  if (!email || blockedEmails.size === 0) return false;
  const normalized = String(email).trim().toLowerCase();
  if (!normalized) return false;
  const localPart = normalized.split('@')[0];
  for (const rule of blockedEmails) {
    if (rule.includes('@') ? normalized === rule : localPart === rule) return true;
  }
  return false;
}

function isSlotBlocked(slot) {
  const acc = knownGoogleAccounts.get(slot);
  return !!(acc && acc.email && isEmailBlocked(acc.email));
}

function getFirstAllowedSlot(fallback = 0) {
  const allAccounts = Array.from(knownGoogleAccounts.values()).filter(a => a && typeof a.slot === 'number' && a.email);
  if (allAccounts.length === 0) return fallback;
  const allowed = allAccounts.find(a => !isEmailBlocked(a.email));
  return allowed ? allowed.slot : null;
}

/** Applies overrides sent with a job: proEmails[] and tierOverrides { email: 'pro' | 'free' | 'auto' }. */
function applyTierOverrides(proEmails, tierOverrides) {
  let changed = false;
  if (Array.isArray(proEmails)) {
    for (const e of proEmails) {
      const email = String(e || '').trim().toLowerCase();
      if (email && accountTierOverrides.get(email) !== 'pro') { accountTierOverrides.set(email, 'pro'); changed = true; }
    }
  }
  if (tierOverrides && typeof tierOverrides === 'object') {
    for (const [e, t] of Object.entries(tierOverrides)) {
      const email = String(e || '').trim().toLowerCase();
      if (!email) continue;
      const tier = String(t || '').toLowerCase();
      if (tier === 'pro' || tier === 'free') {
        if (accountTierOverrides.get(email) !== tier) { accountTierOverrides.set(email, tier); changed = true; }
      } else if (accountTierOverrides.has(email) && !(Array.isArray(proEmails) && proEmails.map(x => String(x).toLowerCase()).includes(email))) {
        accountTierOverrides.delete(email); changed = true;
      }
    }
  }
  if (changed) persistTierOverrides();
}

/**
 * Pro-first account choice for Gemini. Order:
 *   1. idle Pro account   2. busy Pro account (queues on its own tab)
 *   3. idle unknown-tier  4. idle Free   5. busy unknown / Free
 * Signed-out and exhausted (quota) slots are skipped. Ties follow the Settings priority order, then the hinted slot.
 * Returns { slot, reason } or null when no account is known.
 */
function chooseGeminiAccount(hintSlot, dispatchMode, excludeSlot, onlySlots) {
  const accounts = Array.from(knownGoogleAccounts.values()).filter(a => a && typeof a.slot === 'number' && a.email && !isEmailBlocked(a.email));
  if (accounts.length === 0) return null;
  const order = lastAccountPriorityOrder.length ? lastAccountPriorityOrder : [];
  const prio = (slot) => {
    const i = order.indexOf(slot);
    return i === -1 ? 100 + slot : i;
  };
  const tierRank = { pro: 0, unknown: 1, free: 2 };
  const healthy = accounts.filter(a => !a.signedOut && !isSlotExhausted('gemini', a.slot) && a.slot !== excludeSlot &&
    (!Array.isArray(onlySlots) || onlySlots.length === 0 || onlySlots.includes(a.slot)));
  if (healthy.length === 0) return null;
  const scored = healthy.map(a => {
    const tier = getAccountTier(a);
    const busy = isSlotBusy('gemini', a.slot);
    // Pro: busy Pro still beats idle Free (queue on Pro). Others: idle first.
    let bucket = tier === 'pro' ? (busy ? 1 : 0) : (busy ? 4 : (tier === 'unknown' ? 2 : 3));
    // Accounts that keep stalling go last, used only when nothing else is left.
    if (isSlotUnhealthy('gemini', a.slot)) bucket += 10;
    return { a, tier, busy, bucket };
  });
  // Batch ("multi") mode spreads work: any idle account beats a busy Pro.
  if (dispatchMode === 'multi') {
    for (const x of scored) if (x.tier === 'pro' && x.busy) x.bucket = 3.5;
  }
  scored.sort((x, y) =>
    (x.bucket - y.bucket) ||
    (tierRank[x.tier] - tierRank[y.tier]) ||
    (prio(x.a.slot) - prio(y.a.slot)) ||
    ((x.a.slot === hintSlot ? 0 : 1) - (y.a.slot === hintSlot ? 0 : 1)) ||
    (x.a.slot - y.a.slot)
  );
  const best = scored[0];
  const label = best.tier === 'pro' ? (best.busy ? 'Pro account (busy, queued on its tab)' : 'idle Pro account')
    : best.tier === 'unknown' ? 'no Pro available; account tier unknown' : 'no Pro available; Free fallback';
  return { slot: best.a.slot, tier: best.tier, reason: label, summary: scored.map(x => `${x.a.slot}:${x.tier}${x.busy ? '(busy)' : ''}`).join(', ') };
}

function lockTab(tabId) {
  if (tabId) busyTabs.add(tabId);
}

function releaseTab(tabId) {
  if (tabId) busyTabs.delete(tabId);
}

function maskEmail(email) {
  if (!email || typeof email !== 'string') return 'anonymous';
  const trimmed = email.trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx === -1) return 'masked';
  const user = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  const visible = user.slice(0, Math.min(2, user.length));
  return `${visible}***@${domain}`;
}

function emitAuditLog(event, details, extra = {}) {
  const logItem = {
    event,
    details,
    timestamp: Date.now(),
    ...extra
  };
  try {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "AUDIT_LOG",
        data: logItem
      }));
    }
  } catch (e) {}
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.get(['bei_recent_logs'], (res) => {
        const logs = Array.isArray(res.bei_recent_logs) ? res.bei_recent_logs : [];
        logs.push(logItem);
        if (logs.length > 200) logs.splice(0, logs.length - 200);
        chrome.storage.local.set({ bei_recent_logs: logs });
      });
    }
  } catch (e) {}
}

let cachedBrowserInfo = { browser: 'chrome', browserName: 'Google Chrome' };
async function detectExtensionBrowser() {
  try {
    if (typeof navigator !== 'undefined' && navigator.brave && typeof navigator.brave.isBrave === 'function') {
      if (await navigator.brave.isBrave()) {
        cachedBrowserInfo = { browser: 'brave', browserName: 'Brave' };
        return cachedBrowserInfo;
      }
    }
  } catch (e) {}
  try {
    if (typeof chrome !== 'undefined' && ((chrome && chrome.brave) || (chrome && chrome.braveWallet))) {
      cachedBrowserInfo = { browser: 'brave', browserName: 'Brave' };
      return cachedBrowserInfo;
    }
  } catch (e) {}
  const ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '') || '';
  if (ua.includes('Edg/')) {
    cachedBrowserInfo = { browser: 'edge', browserName: 'Microsoft Edge' };
    return cachedBrowserInfo;
  }
  if (ua.includes('Chrome')) {
    cachedBrowserInfo = { browser: 'chrome', browserName: 'Google Chrome' };
    return cachedBrowserInfo;
  }
  cachedBrowserInfo = { browser: 'chrome', browserName: 'Google Chrome' };
  return cachedBrowserInfo;
}
detectExtensionBrowser().catch(() => {});

// Load saved project folder path and cached Google accounts
let currentProjectDir = DEFAULT_PROJECT_DIR;
let projectDirManual = false; // true once the user saves a folder in the popup
let storedDefaultModelQuality = 'auto';
let storedDefaultAspectRatio = '1:1';
let cleanCutoutMode = true;
let noAiSlopMode = false;

const CLEAN_CUTOUT_MARKER = '[CLEAN CUTOUT SILHOUETTE]';
const CLEAN_CUTOUT_DIRECTIVE = `\n${CLEAN_CUTOUT_MARKER}: Design for clean 1-click background removal. Group hair into solid, cohesive, chunky locks with NO loose stray hairs and NO tiny enclosed background holes between hair strands, ropes, straps, chains, fingers, or weapon gaps; keep ropes, belts, and accessories flush against the body/clothing. Render a crisp, hard-edged outer silhouette with zero glowing aura, mist, floating particles, soft rim-light bleed, or semi-transparent anti-aliased white/pink/green edge fringes. Place on a pure, uniform, flat solid WHITE (#FFFFFF) background with zero gradients, zero floor/cast shadows, and zero background color spill or colored light on the character edges.`;

const NO_AI_SLOP_MARKER = '[NO AI SLOP]';
const NO_AI_SLOP_DIRECTIVE = `\n${NO_AI_SLOP_MARKER}: Render with an authentic human-crafted aesthetic. Use matte tactile surfaces with natural micro-imperfections, subtle grain and material wear, slightly asymmetric candid composition, off-center natural framing, a single motivated physical light source with realistic deep shadows, a restrained muted natural color palette, and varied intentional level of detail with quiet breathing room. STRICTLY AVOID: plastic or glossy sheen, airbrushed skin, 3D render/Unreal Engine/Octane look, harsh rim light or glowing halos, everywhere volumetric haze, teal-and-orange color grading, neon cyan or purple gradients, yellow tint filter, oversaturation, dead-center hyper-symmetry, and over-rendered noise.`;

// Job ids whose sender said the cutout directive doesn't fit (backgrounds, maps, UI, scenes).
const noCutoutJobIds = new Set();
function markJobNoCutout(jobId) {
  if (!jobId) return;
  noCutoutJobIds.add(jobId);
  if (noCutoutJobIds.size > 500) noCutoutJobIds.delete(noCutoutJobIds.values().next().value);
}

function applyCleanCutoutDirective(prompt, mode = 'image', jobId = null) {
  if (!cleanCutoutMode || !prompt || typeof prompt !== 'string') return prompt;
  if (jobId && noCutoutJobIds.has(jobId)) return prompt;
  if (mode === 'gif' || mode === 'animate' || mode === 'text') return prompt;
  if (prompt.includes(CLEAN_CUTOUT_MARKER)) return prompt;
  return `${prompt}${CLEAN_CUTOUT_DIRECTIVE}`;
}

// jobId -> { hex, auto, reason, warning } once chosen; before that { keyColor, text } as sent by the caller.
const jobKeyColors = new Map();
function rememberKeyColor(jobId, value) {
  jobKeyColors.set(jobId, value);
  if (jobKeyColors.size > 500) jobKeyColors.delete(jobKeyColors.keys().next().value);
}

/** Cutout jobs: picks the background color that is easiest to remove (measured in the references) and writes it into the prompt. */
async function applyKeyColor(prompt, mode, jobId, images) {
  const picker = globalThis.MythicKeyColor;
  const info = jobKeyColors.get(jobId);
  if (!picker || !info || typeof prompt !== 'string' || mode === 'gif' || mode === 'animate' || mode === 'text') return prompt;
  let choice = info;
  if (!choice.hex) {
    const named = picker.parseColor(info.keyColor);
    const bins = named ? null : await picker.measureImages((images || []).map(i => (typeof i === 'string' ? i : i?.url)));
    choice = picker.pick({ text: info.text || prompt, keyColor: named, bins });
  }
  if (!choice.reported) {
    rememberKeyColor(jobId, { ...choice, reported: true });
    const detail = `Key color: ${picker.describe(choice.hex)}, ${choice.reason}.${choice.warning ? ` ${choice.warning}` : ''}`;
    emitAuditLog('KEY_COLOR', `Job ${jobId}: ${detail}`, { jobId });
    sendToBridge({ type: 'GENERATION_PROGRESS', data: { jobId, step: 'key_color', detail } });
  }
  return picker.applyToPrompt(prompt, choice.hex);
}

function applyNoAiSlopDirective(prompt, mode = 'image') {
  if (!noAiSlopMode || !prompt || typeof prompt !== 'string') return prompt;
  if (mode === 'text') return prompt;
  if (prompt.includes(NO_AI_SLOP_MARKER)) return prompt;
  return `${prompt}${NO_AI_SLOP_DIRECTIVE}`;
}
if (chrome.storage && chrome.storage.local) {
  chrome.storage.local.get(['mythicProjectDir', 'mythicProjectDirManual', 'mythicKnownGoogleAccounts', 'defaultModelQuality', 'defaultAspectRatio', 'cleanCutoutMode', 'noAiSlopMode'], (result) => {
    if (result && result.mythicProjectDir) {
      currentProjectDir = result.mythicProjectDir;
    }
    projectDirManual = Boolean(result && result.mythicProjectDirManual);
    if (result && result.defaultModelQuality) {
      storedDefaultModelQuality = result.defaultModelQuality;
    }
    if (result && result.defaultAspectRatio) {
      storedDefaultAspectRatio = result.defaultAspectRatio;
    }
    if (result && typeof result.cleanCutoutMode === 'boolean') {
      cleanCutoutMode = result.cleanCutoutMode;
    }
    if (result && typeof result.noAiSlopMode === 'boolean') {
      noAiSlopMode = result.noAiSlopMode;
    }
    if (result && Array.isArray(result.mythicKnownGoogleAccounts)) {
      result.mythicKnownGoogleAccounts.forEach(acc => {
        if (acc && typeof acc.slot === 'number' && acc.email && !isSystemEmail(acc.email)) {
          knownGoogleAccounts.set(acc.slot, acc);
        }
      });
      console.log(`[MythicFrame BEI] Restored ${knownGoogleAccounts.size} known Google accounts from cache.`);
    }
  });

  if (chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local') {
        if (changes.defaultModelQuality) storedDefaultModelQuality = changes.defaultModelQuality.newValue || 'auto';
        if (changes.defaultAspectRatio) storedDefaultAspectRatio = changes.defaultAspectRatio.newValue || '1:1';
        if (changes.mythicProjectDir) currentProjectDir = changes.mythicProjectDir.newValue || DEFAULT_PROJECT_DIR;
        if (changes.cleanCutoutMode && typeof changes.cleanCutoutMode.newValue === 'boolean') {
          cleanCutoutMode = changes.cleanCutoutMode.newValue;
        }
        if (changes.noAiSlopMode && typeof changes.noAiSlopMode.newValue === 'boolean') {
          noAiSlopMode = changes.noAiSlopMode.newValue;
        }
      }
    });
  }
}

function persistKnownAccounts() {
  if (chrome.storage && chrome.storage.local) {
    chrome.storage.local.set({
      mythicKnownGoogleAccounts: Array.from(knownGoogleAccounts.values())
    });
  }
}

function persistSessionJobs() {
  if (chrome.storage && chrome.storage.session) {
    try {
      chrome.storage.session.set({
        beiActiveJobs: Array.from(activeJobs.entries())
      });
    } catch (e) {}
  }
}

function restoreSessionJobs() {
  if (chrome.storage && chrome.storage.session) {
    chrome.storage.session.get(['beiActiveJobs'], (res) => {
      if (res && Array.isArray(res.beiActiveJobs)) {
        for (const [id, job] of res.beiActiveJobs) {
          if (!activeJobs.has(id)) {
            activeJobs.set(id, job);
          }
          if (job && job.tabId) {
            lockTab(job.tabId);
          }
        }
        console.log(`[MythicFrame BEI] Restored ${res.beiActiveJobs.length} active jobs and tab locks from session storage.`);
      }
    });
  }
}
restoreSessionJobs();

// Keep-alive port connection handler to prevent worker sleep during long generations
const activeKeepAlivePorts = new Set();
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "mythicframe-bei-keepalive") {
    activeKeepAlivePorts.add(port);
    port.onDisconnect.addListener(() => {
      activeKeepAlivePorts.delete(port);
    });
  }
});

// Periodic alarm keepalive
if (chrome.alarms) {
  chrome.alarms.create("mythicBEIKeepAlive", { periodInMinutes: 0.3 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === "mythicBEIKeepAlive") {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        connectBridge();
      } else {
        try {
          ws.send(JSON.stringify({ type: "ping", timestamp: Date.now() }));
        } catch (e) {}
      }
    }
  });
}

function isSystemEmail(email) {
  const lower = (email || '').toLowerCase();
  return lower.includes('noreply') || 
         lower.includes('support@google.com') || 
         lower.includes('google-support') ||
         lower.includes('example.com');
}

let isScanningAccounts = false;

/**
 * Silently scans Google Account slots (/u/0/ to /u/3/) in the background
 * Probes unknown slots, extracts their emails via the DOM, caches them permanently,
 * and immediately closes the temporary probe tabs.
 */
async function scanGoogleAccounts() {
  if (isScanningAccounts) {
    console.log("[MythicFrame BEI] Account scan already running...");
    return Array.from(knownGoogleAccounts.values());
  }
  isScanningAccounts = true;
  console.log("[MythicFrame BEI] Starting silent scan of Google accounts across slots /u/0 through /u/3...");

  try {
    // 1. Discover already open tabs first
    await discoverTabs();

    // 2. Probe unknown slots 0 through 5
    const slots = Array.from(new Set([0, 1, ...Array.from(knownGoogleAccounts.keys()).filter(isSlotSignedOut)]));
    for (const slot of slots) {
      if (knownGoogleAccounts.has(slot) && knownGoogleAccounts.get(slot).email && !isSlotSignedOut(slot)) {
        continue; // Already identified!
      }

      // Check if a tab is already open for this slot
      const allTabs = await chrome.tabs.query({});
      const existingTab = allTabs.find(t => {
        const u = (t.url || t.pendingUrl || '').toLowerCase();
        if (!u.includes("gemini.google.com")) return false;
        const slotMatch = u.match(/\/u\/(\d+)/);
        const s = slotMatch ? parseInt(slotMatch[1], 10) : 0;
        return s === slot;
      });

      if (existingTab && existingTab.id) {
        const em = await extractTabEmail(existingTab.id, "gemini", slot);
        if (em && !isSystemEmail(em)) {
          upsertAccount(slot, { slot, email: em, name: em });
        }
        continue;
      }

      // Open a single silent background tab in BEI group
      try {
        console.log(`[MythicFrame BEI] Probing slot ${slot} via background tab...`);
        const probeTab = await chrome.tabs.create({
          url: `https://gemini.google.com/u/${slot}/app`,
          active: false
        });
        await organizeTabIntoBEIGroup(probeTab.id, 'same_window_group', false);
        await waitForTabReady(probeTab.id, 7000);
        const em = await extractTabEmail(probeTab.id, "gemini", slot);
        if (em && !isSystemEmail(em)) {
          upsertAccount(slot, { slot, email: em, name: em });
          console.log(`[MythicFrame BEI] Discovered Google account for slot ${slot}: ${em}`);
        }
        // Remove temporary probe tab
        try {
          await chrome.tabs.remove(probeTab.id);
        } catch (e) {}
      } catch (probeErr) {
        console.warn(`[MythicFrame BEI] Slot ${slot} probe notice:`, probeErr);
      }
    }

    persistKnownAccounts();

    // Broadcast updated accounts to bridge
    const updatedTabs = await discoverTabs();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ 
        type: "tabs_list", 
        data: { 
          tabs: updatedTabs,
          accounts: Array.from(knownGoogleAccounts.values())
        } 
      }));
    }
  } finally {
    isScanningAccounts = false;
  }

  return Array.from(knownGoogleAccounts.values());
}

/**
 * Fetches Google accounts directly from Google session ListAccounts endpoint if available
 */
let lastAccountsRefreshAt = 0;
const ACCOUNTS_REFRESH_INTERVAL_MS = 60000;

async function refreshGoogleAccountsList(force = false) {
  // Network round trip to accounts.google.com: at most once a minute unless forced.
  if (!force && Date.now() - lastAccountsRefreshAt < ACCOUNTS_REFRESH_INTERVAL_MS) return;
  lastAccountsRefreshAt = Date.now();
  try {
    const res = await fetch("https://accounts.google.com/ListAccounts?json=standard", {
      credentials: "include"
    });
    if (res.ok) {
      const text = await res.text();
      const cleanJson = text.replace(/^\)\]\}'/, '').trim();
      const data = JSON.parse(cleanJson);
      if (Array.isArray(data) && Array.isArray(data[1])) {
        data[1].forEach((acc, idx) => {
          let email = "";
          let name = "";
          if (Array.isArray(acc)) {
            for (const item of acc) {
              if (typeof item === 'string' && item.includes('@') && !isSystemEmail(item)) {
                email = item;
                break;
              }
            }
            if (typeof acc[0] === 'string' && !acc[0].includes('@')) name = acc[0];
          } else if (acc && typeof acc === 'object') {
            email = acc.email || acc.user_email || "";
            name = acc.name || acc.display_name || "";
          }
          // This list can still include expired sessions: it must not revive a signed-out slot.
          if (email && !isSystemEmail(email) && !isSlotSignedOut(idx)) {
            upsertAccount(idx, { slot: idx, email, name });
          }
        });
        persistKnownAccounts();
      }
    }
  } catch (err) {
    // Expected on modern Google accounts
  }
}

/**
 * Programmatically injects content scripts into open tabs
 */
async function ensureContentScriptInjected(tabId, target) {
  if (!chrome.scripting || !chrome.scripting.executeScript) return;
  try {
    // Probe if script is already responsive to prevent duplicate listeners
    const isAlive = await new Promise(resolve => {
      try {
        chrome.tabs.sendMessage(tabId, { action: 'PING' }, (resp) => {
          if (chrome.runtime.lastError) {
            resolve(false);
          } else {
            resolve(Boolean(resp && resp.pong));
          }
        });
      } catch (e) {
        resolve(false);
      }
    });

    if (isAlive) {
      console.log(`[MythicFrame BEI] Content script already active on tab ${tabId}. Skipping injection.`);
      return;
    }

    const scriptFiles = target === "gemini" 
      ? ["scripts/protocol.js", "scripts/gemini_content.js"]
      : ["scripts/protocol.js", "scripts/chatgpt_content.js"];

    await chrome.scripting.executeScript({
      target: { tabId },
      files: scriptFiles
    });
    await new Promise(r => setTimeout(r, 300));
  } catch (err) {
    console.debug(`[MythicFrame BEI] Script injection notice for tab ${tabId}:`, err?.message || err);
  }
}

/**
 * Scans all open tabs and injects content scripts into any existing Gemini / ChatGPT tabs
 */
async function injectAllExistingTabs() {
  try {
    const allTabs = await chrome.tabs.query({});
    for (const tab of allTabs) {
      if (!tab.id || !tab.url) continue;
      if (tab.url.includes("gemini.google.com")) {
        await ensureContentScriptInjected(tab.id, "gemini");
      } else if (tab.url.includes("chatgpt.com")) {
        await ensureContentScriptInjected(tab.id, "chatgpt");
      }
    }
  } catch (e) {
    console.warn("[MythicFrame BEI] Error injecting into existing tabs:", e);
  }
}

async function isBridgeServerListening() {
  try {
    const res = await fetch("http://127.0.0.1:58925/status", {
      method: "GET",
      signal: AbortSignal.timeout ? AbortSignal.timeout(600) : undefined
    });
    return res.status < 500;
  } catch (e) {
    return false;
  }
}

async function connectBridge() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  // Pre-flight check: verify bridge port is listening before creating WebSocket
  // to completely eliminate net::ERR_CONNECTION_REFUSED error banners in chrome://extensions
  const isListening = await isBridgeServerListening();
  if (!isListening) {
    updateBadge(false);
    scheduleReconnect();
    return;
  }

  try {
    ws = new WebSocket(BRIDGE_WS_URL);

    ws.onopen = async () => {
      console.log("[MythicFrame BEI Worker] Connected to bridge on port 58925");
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      startHeartbeat();
      updateBadge(true);

      // Refresh Google accounts list from session
      await refreshGoogleAccountsList(true);

      // Inject into any existing tabs immediately so they are ready
      await injectAllExistingTabs();

      // Report discovered tabs & detected emails to bridge
      await detectExtensionBrowser();
      const tabs = await discoverTabs();
      ws.send(JSON.stringify({
        type: "browser_bridge_connected",
        data: {
          version: chrome.runtime?.getManifest?.()?.version || "1.2.0",
          name: "MythicFrame BEI Bridge",
          browser: cachedBrowserInfo.browser,
          browserName: cachedBrowserInfo.browserName,
          projectDir: currentProjectDir,
          projectDirManual,
          tabs,
          accounts: Array.from(knownGoogleAccounts.values()),
          timestamp: Date.now()
        }
      }));
    };

    ws.onmessage = async (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "pong") {
          if (Array.isArray(msg.pendingJobIds)) reconcileWithServer(msg.pendingJobIds);
          return;
        }
        await handleBridgeCommand(msg);
      } catch (err) {
        console.warn("[MythicFrame BEI Worker] Error handling bridge message:", err);
      }
    };

    ws.onerror = (err) => {
      console.warn("[MythicFrame BEI Worker] Bridge WebSocket error:", err);
    };

    ws.onclose = () => {
      stopHeartbeat();
      updateBadge(false);
      console.log("[MythicFrame BEI Worker] Bridge disconnected. Reconnecting in 3s...");
      scheduleReconnect();
    };
  } catch (err) {
    scheduleReconnect();
  }
}

function startHeartbeat() {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "ping", timestamp: Date.now() }));
    }
  }, 12000);
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function scheduleReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connectBridge, 3000);
}

function updateBadge(connected) {
  if (chrome.action && chrome.action.setBadgeText) {
    chrome.action.setBadgeText({ text: connected ? "ON" : "OFF" });
    chrome.action.setBadgeBackgroundColor({ color: connected ? "#9333ea" : "#64748b" });
  }
}

/**
 * Extracts active account email from a tab using message, DOM execution, or session mapping
 */
async function extractTabEmail(tabId, target, accountSlot = 0) {
  // Checked before the cache: a signed-out page must not report the remembered email.
  if (target === 'gemini' && await checkTabAuth(tabId, accountSlot) === 'signed_out') {
    tabEmailsCache.delete(tabId);
    return "";
  }
  if (tabEmailsCache.has(tabId) && tabEmailsCache.get(tabId)) {
    return tabEmailsCache.get(tabId);
  }

  // 1. Try content script GET_TAB_INFO message
  try {
    const resp = await new Promise((resolve) => {
      chrome.tabs.sendMessage(tabId, { action: "GET_TAB_INFO" }, (res) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(res);
      });
    });
    if (resp && resp.email && !isSystemEmail(resp.email)) {
      tabEmailsCache.set(tabId, resp.email);
      if (target === "gemini") {
        upsertAccount(accountSlot, { slot: accountSlot, email: resp.email, name: resp.email, tier: resp.tier });
      }
      return resp.email;
    }
  } catch (e) {}

  // 2. Direct script execution fallback across all frames (handles OneGoogle iframe & top-bar)
  try {
    if (chrome.scripting && chrome.scripting.executeScript) {
      const results = await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: () => {
          function isSys(em) {
            const l = (em || '').toLowerCase();
            return l.includes('noreply') || l.includes('support@google.com') || l.includes('example.com');
          }

          // A. Helper from content script
          if (typeof window.__MYTHIC_BEI_GET_EMAIL__ === 'function') {
            const em = window.__MYTHIC_BEI_GET_EMAIL__();
            if (em && !isSys(em)) return em;
          }

          // B. Any element with aria-label, title, data-identifier, or data-email with @
          const els = document.querySelectorAll("[aria-label*='@'], [title*='@'], [data-identifier*='@'], [data-email*='@']");
          for (const el of els) {
            const str = (el.getAttribute('aria-label') || '') + ' ' + 
                        (el.getAttribute('title') || '') + ' ' + 
                        (el.getAttribute('data-identifier') || '') + ' ' + 
                        (el.getAttribute('data-email') || '');
            const m = str.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
            if (m && !isSys(m[1])) return m[1];
          }

          // C. Google avatar & account buttons
          const btns = document.querySelectorAll("a[href*='SignOutOptions'], a[href*='accounts.google.com'], a.gb_d, div.gb_d, button.gb_d, [role='button'][aria-expanded]");
          for (const btn of btns) {
            let n = btn;
            for (let d = 0; d < 4 && n; d++) {
              const str = (n.getAttribute('aria-label') || '') + ' ' + 
                          (n.getAttribute('title') || '') + ' ' + 
                          (n.innerText || '') + ' ' + 
                          (n.textContent || '');
              const m = str.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
              if (m && !isSys(m[1])) return m[1];
              n = n.parentElement;
            }
          }

          // D. WIZ_global_data
          if (window.WIZ_global_data && typeof window.WIZ_global_data === 'object') {
            for (const k of Object.keys(window.WIZ_global_data)) {
              const val = String(window.WIZ_global_data[k]);
              const m = val.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
              if (m && !isSys(m[1])) return m[1];
            }
          }

          // E. Document HTML regex
          const html = document.documentElement ? document.documentElement.innerHTML : '';
          const mHtml = html.match(/([a-zA-Z0-9._%+-]+@gmail\.com)/);
          if (mHtml && !isSys(mHtml[1])) return mHtml[1];

          return "";
        }
      });

      if (results && results.length > 0) {
        for (const r of results) {
          if (r && r.result && !isSystemEmail(r.result)) {
            const emailFound = r.result;
            tabEmailsCache.set(tabId, emailFound);
            if (target === "gemini") {
              try {
                chrome.scripting.executeScript({
                  target: { tabId },
                  func: () => {
                    if (typeof window.__MYTHIC_BEI_GET_TIER__ === 'function') {
                      return window.__MYTHIC_BEI_GET_TIER__();
                    }
                    return { tier: 'unknown', capabilities: { image: true, video: false, music: true, text: true } };
                  }
                }).then(tierRes => {
                  const tData = tierRes?.[0]?.result || { tier: 'unknown', capabilities: { image: true, video: false, music: true, text: true } };
                  upsertAccount(accountSlot, {
                    slot: accountSlot,
                    email: emailFound,
                    name: emailFound,
                    tier: tData.tier,
                    capabilities: tData.capabilities
                  });
                  persistKnownAccounts();
                }).catch(() => {
                  upsertAccount(accountSlot, {
                    slot: accountSlot,
                    email: emailFound,
                    name: emailFound,
                    tier: 'unknown',
                    capabilities: { image: true, video: false, music: true, text: true }
                  });
                });
              } catch (e) {
                upsertAccount(accountSlot, {
                  slot: accountSlot,
                  email: emailFound,
                  name: emailFound,
                  tier: 'unknown',
                  capabilities: { image: true, video: false, music: true, text: true }
                });
              }
            }
            return emailFound;
          }
        }
      }
    }
  } catch (e) {}

  // 3. Fallback to Google Accounts session list for this slot
  if (target === "gemini" && knownGoogleAccounts.has(accountSlot) && !isSlotSignedOut(accountSlot)) {
    const acc = knownGoogleAccounts.get(accountSlot);
    if (acc && acc.email) {
      tabEmailsCache.set(tabId, acc.email);
      return acc.email;
    }
  }

  return "";
}

// Concurrent callers (e.g. the popup sends GET_WORKER_STATUS and QUERY_TABS_STATUS at once)
// share one in-flight scan instead of each probing every tab.
let discoverTabsInFlight = null;
function discoverTabs() {
  if (!discoverTabsInFlight) {
    discoverTabsInFlight = discoverTabsUncached().finally(() => { discoverTabsInFlight = null; });
  }
  return discoverTabsInFlight;
}

// Discarded tabs can't answer messages or run scripts; probing them only adds timeouts.
function tabEmailFor(tab, target, slot) {
  if (tab.discarded) return Promise.resolve(tabEmailsCache.get(tab.id) || null);
  return extractTabEmail(tab.id, target, slot);
}

async function discoverTabsUncached() {
  await refreshGoogleAccountsList();
  const tabsList = [];

  try {
    const allTabs = (await chrome.tabs.query({})).filter(t => t.url && t.id &&
      (t.url.includes("gemini.google.com") || t.url.includes("chatgpt.com")));
    // Probe all AI tabs in parallel rather than one after another.
    const emails = await Promise.all(allTabs.map(t => {
      if (t.url.includes("gemini.google.com")) {
        const m = t.url.match(/\/u\/(\d+)/);
        return tabEmailFor(t, "gemini", m ? parseInt(m[1], 10) : 0);
      }
      return tabEmailFor(t, "chatgpt", 0);
    }).map(p => p.catch(() => null)));
    for (const [i, tab] of allTabs.entries()) {
      if (tab.url.includes("gemini.google.com")) {
        const slotMatch = tab.url.match(/\/u\/(\d+)/);
        const slot = slotMatch ? parseInt(slotMatch[1], 10) : 0;
        const email = emails[i];
        if (email && !isSystemEmail(email)) {
          upsertAccount(slot, { slot, email, name: email });
        }
        const chatInfo = tabChatHistory.get(tab.id);
        const rawTitle = (tab.title || '').replace(/^Gemini\s*[-–—|•]\s*/i, '').replace(/\s*[-–—|•]\s*Gemini$/i, '').trim();
        const chatName = chatInfo?.chatName || (rawTitle && rawTitle.toLowerCase() !== 'gemini' ? rawTitle : 'New Chat');
        tabsList.push({
          tabId: tab.id,
          url: tab.url,
          target: "gemini",
          accountSlot: slot,
          email: email || (knownGoogleAccounts.get(slot)?.email) || undefined,
          tier: getAccountTier(knownGoogleAccounts.get(slot)),
          limitedUntil: getSlotLimitUntil('gemini', slot) || undefined,
          signedOut: isSlotSignedOut(slot),
          chatName,
          title: tab.title || "Gemini Web",
          active: tab.active
        });
      } else if (tab.url.includes("chatgpt.com")) {
        const email = emails[i];
        const chatInfo = tabChatHistory.get(tab.id);
        const rawTitle = (tab.title || '').replace(/^ChatGPT\s*[-–—|•]\s*/i, '').replace(/\s*[-–—|•]\s*ChatGPT$/i, '').trim();
        const chatName = chatInfo?.chatName || (rawTitle && rawTitle.toLowerCase() !== 'chatgpt' ? rawTitle : 'New Chat');
        tabsList.push({
          tabId: tab.id,
          url: tab.url,
          target: "chatgpt",
          email: email || undefined,
          tier: 'standard',
          chatName,
          title: tab.title || "ChatGPT Web",
          active: tab.active
        });
      }
    }
  } catch (err) {
    console.warn("[MythicFrame BEI Worker] Error querying tabs:", err);
  }
  return tabsList;
}

let beiDedicatedWindowId = null;

/**
 * Organizes BEI tabs into a single dedicated Chrome Tab Group ("MythicFrame BEI")
 * Supports same window group, dedicated new window, and foreground/background focus.
 * Strictly deduplicates: reuses existing "MythicFrame BEI" tab group across all windows.
 */
async function organizeTabIntoBEIGroup(tabId, tabMode = 'new_window_group', bringTabToFront = false) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab) return;

    // 1. If tab is ALREADY inside an existing "MythicFrame BEI" group, avoid redundant operations
    if (chrome.tabGroups && tab.groupId && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
      try {
        const currentGroup = await chrome.tabGroups.get(tab.groupId);
        if (currentGroup && currentGroup.title === "MythicFrame BEI") {
          beiDedicatedWindowId = tab.windowId;
          if (bringTabToFront) {
            try {
              await chrome.tabs.update(tab.id, { active: true });
              if (tab.windowId) {
                await focusWindow(tab.windowId);
              }
            } catch (e) {}
          }
          return;
        }
      } catch (e) {}
    }

    // 2. Discover any existing "MythicFrame BEI" tab groups globally across all windows
    let existingGroup = null;
    if (chrome.tabGroups) {
      try {
        const allGroups = await chrome.tabGroups.query({ title: "MythicFrame BEI" });
        if (allGroups && allGroups.length > 0) {
          existingGroup = allGroups[0];
          beiDedicatedWindowId = existingGroup.windowId;

          // Consolidate any duplicate groups created by previous sessions/bugs into the primary group
          if (allGroups.length > 1) {
            for (let i = 1; i < allGroups.length; i++) {
              const dupGroup = allGroups[i];
              try {
                const dupTabs = await chrome.tabs.query({ groupId: dupGroup.id });
                if (dupTabs && dupTabs.length > 0) {
                  const tabIdsToMove = dupTabs.map(t => t.id);
                  if (dupGroup.windowId !== existingGroup.windowId) {
                    await chrome.tabs.move(tabIdsToMove, { windowId: existingGroup.windowId, index: -1 });
                  }
                  await chrome.tabs.group({ tabIds: tabIdsToMove, groupId: existingGroup.id });
                }
              } catch (e) {}
            }
          }
        }
      } catch (e) {}
    }

    // 3. If an existing "MythicFrame BEI" group exists, route this tab into it
    if (existingGroup) {
      if (tab.windowId !== existingGroup.windowId) {
        await chrome.tabs.move(tab.id, { windowId: existingGroup.windowId, index: -1 });
      }
      await chrome.tabs.group({ tabIds: [tab.id], groupId: existingGroup.id });
    } else {
      // 4. No "MythicFrame BEI" group exists anywhere yet. Create one now.
      if (tabMode === 'new_window_group') {
        let winExists = false;
        if (beiDedicatedWindowId) {
          try {
            const win = await chrome.windows.get(beiDedicatedWindowId);
            if (win) winExists = true;
          } catch (e) {
            beiDedicatedWindowId = null;
          }
        }

        if (!winExists) {
          const newWin = await chrome.windows.create({
            tabId: tab.id,
            focused: Boolean(bringTabToFront)
          });
          beiDedicatedWindowId = newWin.id;
          if (chrome.tabGroups) {
            try {
              const groupId = await chrome.tabs.group({ tabIds: [tab.id] });
              await chrome.tabGroups.update(groupId, { title: "MythicFrame BEI", color: "purple" });
            } catch (e) {}
          }
        } else {
          if (tab.windowId !== beiDedicatedWindowId) {
            await chrome.tabs.move(tab.id, { windowId: beiDedicatedWindowId, index: -1 });
          }
          if (chrome.tabGroups) {
            try {
              const groupId = await chrome.tabs.group({ tabIds: [tab.id] });
              await chrome.tabGroups.update(groupId, { title: "MythicFrame BEI", color: "purple" });
            } catch (e) {}
          }
        }
      } else if (chrome.tabGroups) {
        // same_window_group or default mode: group tab in current window
        try {
          const groupId = await chrome.tabs.group({ tabIds: [tab.id] });
          await chrome.tabGroups.update(groupId, { title: "MythicFrame BEI", color: "purple" });
        } catch (e) {}
      }
    }

    if (bringTabToFront) {
      await chrome.tabs.update(tab.id, { active: true });
      const targetWinId = existingGroup ? existingGroup.windowId : (beiDedicatedWindowId || tab.windowId);
      if (targetWinId) {
        await focusWindow(targetWinId);
      }
    }
  } catch (err) {
    console.debug("[MythicFrame BEI] Tab group organization notice:", err);
  }
}

/**
 * Waits for tab navigation to complete and validates page health (not dead/error page).
 */
async function waitForTabReady(tabId, timeoutMs = 20000) {
  // 1. Wait for chrome tab status === 'complete'
  await new Promise((resolve) => {
    let resolved = false;
    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }, timeoutMs);

    function listener(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        if (!resolved) {
          resolved = true;
          clearTimeout(timeout);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
  });

  // 2. Validate tab health & recover dead/error pages
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab) return false;

    const currentUrl = (tab.url || tab.pendingUrl || '').toLowerCase();
    if (currentUrl.startsWith('chrome-error://') || currentUrl.startsWith('chrome-extension://') || currentUrl === 'about:blank') {
      console.warn(`[MythicFrame BEI] Dead or error page detected on tab ${tabId} (${currentUrl}). Attempting reload recovery...`);
      try {
        await chrome.tabs.reload(tabId);
        await new Promise(r => setTimeout(r, 2000));
      } catch (e) {}
    }

    // 3. Probe in-page DOM responsiveness
    if (chrome.scripting && chrome.scripting.executeScript) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await chrome.scripting.executeScript({
            target: { tabId },
            func: () => {
              const docReady = document.readyState === 'complete' || document.readyState === 'interactive';
              const title = (document.title || '').toLowerCase();
              const isDead = title.includes('error') || title.includes('502') || title.includes('503') || title.includes('500');
              const isSignIn = window.location.href.includes('accounts.google.com/ServiceLogin') || window.location.href.includes('accounts.google.com/signin');
              return { docReady, isDead, isSignIn, url: window.location.href };
            }
          });

          if (res && res[0] && res[0].result) {
            const { docReady, isDead, isSignIn } = res[0].result;
            if (isSignIn) {
              console.warn(`[MythicFrame BEI] Tab requires Google login.`);
              break;
            }
            if (isDead) {
              console.warn(`[MythicFrame BEI] Tab is dead. Reloading...`);
              await chrome.tabs.reload(tabId);
              await new Promise(r => setTimeout(r, 1500));
              continue;
            }
            if (docReady) break;
          }
        } catch (e) {
          await new Promise(r => setTimeout(r, 500));
        }
      }
    }
  } catch (e) {}

  return true;
}

/**
 * Finds matching tab or AUTOMATICALLY opens a new tab in the configured group/window.
 * Deduplicates strictly: checks "MythicFrame BEI" tab group first, all open tabs second.
 * Reuses existing tabs to 100% eliminate duplicate tabs in the browser.
 */
async function findOrCreateTab(target, accountSlot = 0, tabMode = 'new_window_group', bringTabToFront = false, chatSessionMode = 'new_chat', tabSessionId = null, dispatchMode = 'single') {
  const targetSlot = (typeof accountSlot === 'number') ? accountSlot : (parseInt(accountSlot, 10) || 0);
  const lockKey = `${target}:${targetSlot}`;

  // In-flight mutex lock to avoid parallel calls opening duplicate tabs
  if (inFlightTabCreations.has(lockKey)) {
    console.log(`[MythicFrame BEI] Tab creation for ${lockKey} already in flight. Awaiting existing promise...`);
    return await inFlightTabCreations.get(lockKey);
  }

  const creationPromise = (async () => {
    const allTabs = await chrome.tabs.query({});
    let beiGroupTabIds = new Set();

    let primaryBeiWindowId = null;
    if (chrome.tabGroups) {
      try {
        const groups = await chrome.tabGroups.query({ title: "MythicFrame BEI" });
        if (groups && groups.length > 0) {
          primaryBeiWindowId = groups[0].windowId;
          const groupIds = new Set(groups.map(g => g.id));
          allTabs.filter(t => groupIds.has(t.groupId)).forEach(t => beiGroupTabIds.add(t.id));
        }
      } catch (e) {}
    }

    if (target === "gemini") {
      const getSlotFromUrl = (urlStr) => {
        const u = (urlStr || '').toLowerCase();
        const m = u.match(/\/u\/(\d+)/);
        return m ? parseInt(m[1], 10) : 0;
      };

      const isSlotMatch = (t) => {
        const u = (t.url || t.pendingUrl || '').toLowerCase();
        if (!u.includes("gemini.google.com")) return false;
        return getSlotFromUrl(u) === targetSlot;
      };

      const isCleanComposerTab = (t) => {
        const u = (t.url || t.pendingUrl || '').toLowerCase();
        return u.includes("gemini.google.com");
      };

      const allGeminiTabs = allTabs.filter(t => (t.url || t.pendingUrl || '').toLowerCase().includes("gemini.google.com"));
      // Strict Concurrency & Multi-AI Guard: Never reuse a tab locked by an active in-flight job!
      const availableGeminiTabs = allGeminiTabs.filter(t => !busyTabs.has(t.id));

      let matchedTab = null;
      // STRICT MULTI-AI ISOLATION:
      // If the MythicFrame BEI tab group exists, ONLY reuse tabs inside the BEI group.
      // Never touch external browser tabs that belong to other AIs or user browsing sessions!
      if (beiGroupTabIds.size > 0) {
        matchedTab = availableGeminiTabs.find(t => beiGroupTabIds.has(t.id) && isSlotMatch(t));
        if (!matchedTab) {
          // Strict account match: never reuse another account's tab (that sent jobs to the wrong slot).
          const safeCandidates = availableGeminiTabs.filter(t => !t.pinned);
          matchedTab = safeCandidates.find(t => isSlotMatch(t)) || null;
        }
      } else {
        // Cold start before group creation: claim existing tab for slot, or any available unpinned gemini tab
        const safeCandidates = availableGeminiTabs.filter(t => !t.pinned && (!t.groupId || t.groupId === (chrome.tabGroups ? chrome.tabGroups.TAB_GROUP_ID_NONE : -1)));
        matchedTab = safeCandidates.find(t => isSlotMatch(t)) || null;
      }

      if (matchedTab && matchedTab.id) {
        const currentUrl = matchedTab.url || matchedTab.pendingUrl || '';
        const actualSlot = getSlotFromUrl(currentUrl);
        const email = await extractTabEmail(matchedTab.id, "gemini", actualSlot);

        console.log(`[MythicFrame BEI] Reusing idle Gemini tab ${matchedTab.id} for slot ${actualSlot} (In BEI Group: ${beiGroupTabIds.has(matchedTab.id)}).`);
        emitAuditLog('TAB_REUSED', `Reusing Gemini tab ${matchedTab.id} on slot ${actualSlot}`, {
          tabId: matchedTab.id,
          target: 'gemini',
          accountSlot: actualSlot,
          email: maskEmail(email),
          isBatch: dispatchMode === 'multi'
        });

        // Ensure tab is organized into BEI group immediately
        await organizeTabIntoBEIGroup(matchedTab.id, tabMode, bringTabToFront);

        // Wake up tab if discarded by Chrome Memory Saver
        if (matchedTab.discarded) {
          console.log(`[MythicFrame BEI] Tab ${matchedTab.id} was discarded by Chrome. Waking up...`);
          try {
            await chrome.tabs.reload(matchedTab.id);
            await waitForTabReady(matchedTab.id, 10000);
          } catch (e) {}
        }

        const isInApp = currentUrl.includes('/app');
        if (chatSessionMode === 'new_chat' && !isCleanComposerTab(matchedTab)) {
          console.log(`[MythicFrame BEI] 'new_chat' requested: Navigating tab ${matchedTab.id} to clean /u/${actualSlot}/app...`);
          try {
            await chrome.tabs.update(matchedTab.id, { url: `https://gemini.google.com/u/${actualSlot}/app` });
            await waitForTabReady(matchedTab.id, 12000);
            emitAuditLog('TAB_NAVIGATED', `Navigated tab ${matchedTab.id} to /u/${actualSlot}/app (new_chat)`, {
              tabId: matchedTab.id,
              accountSlot: actualSlot,
              email: maskEmail(email)
            });
          } catch (e) {}
        } else if (!isInApp) {
          console.log(`[MythicFrame BEI] Tab ${matchedTab.id} not on /app (${currentUrl}). Navigating to /u/${actualSlot}/app...`);
          try {
            await chrome.tabs.update(matchedTab.id, { url: `https://gemini.google.com/u/${actualSlot}/app` });
            await waitForTabReady(matchedTab.id, 12000);
            emitAuditLog('TAB_NAVIGATED', `Navigated tab ${matchedTab.id} from ${currentUrl} to /u/${actualSlot}/app`, {
              tabId: matchedTab.id,
              accountSlot: actualSlot,
              email: maskEmail(email)
            });
          } catch (e) {}
        } else {
          console.log(`[MythicFrame BEI] Reusing active chat thread on tab ${matchedTab.id} (${currentUrl}) without reloading.`);
        }

        if (bringTabToFront) {
          try {
            await chrome.tabs.update(matchedTab.id, { active: true });
          } catch (e) {}
        }

        await ensureContentScriptInjected(matchedTab.id, "gemini");
        return matchedTab.id;
      }

      // No idle clean matching tab available: Open a dedicated tab strictly for this task!
      console.log(`[MythicFrame BEI Worker] Opening dedicated tab for Gemini slot ${targetSlot} (Mode: ${tabMode}, Focus: ${bringTabToFront}, Batch: ${dispatchMode === 'multi'}, ChatMode: ${chatSessionMode})...`);
      const newTabProps = {
        url: `https://gemini.google.com/u/${targetSlot}/app`,
        active: Boolean(bringTabToFront)
      };
      if (primaryBeiWindowId) {
        newTabProps.windowId = primaryBeiWindowId;
      } else if (allTabs.length > 0 && allTabs[0].windowId) {
        newTabProps.windowId = allTabs[0].windowId;
      }
      let newTab;
      try {
        newTab = await chrome.tabs.create(newTabProps);
      } catch (tabErr) {
        console.warn(`[MythicFrame BEI Worker] tabs.create fallback: ${tabErr.message}`);
        const newWin = await chrome.windows.create({
          url: newTabProps.url,
          focused: Boolean(bringTabToFront)
        });
        primaryBeiWindowId = newWin.id;
        newTab = newWin.tabs && newWin.tabs[0] ? newWin.tabs[0] : (await chrome.tabs.query({ windowId: newWin.id }))[0];
      }
      // Organize into BEI group IMMEDIATELY upon creation
      await organizeTabIntoBEIGroup(newTab.id, tabMode, bringTabToFront);
      await waitForTabReady(newTab.id, 15000);
      await ensureContentScriptInjected(newTab.id, "gemini");

      const email = await extractTabEmail(newTab.id, "gemini", targetSlot);
      emitAuditLog('TAB_OPENED', `Opened new Gemini tab ${newTab.id} for slot ${targetSlot}`, {
        tabId: newTab.id,
        target: 'gemini',
        accountSlot: targetSlot,
        email: maskEmail(email),
        isBatch: dispatchMode === 'multi'
      });

      const updatedTabs = await discoverTabs();
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ 
          type: "tabs_list", 
          data: { 
            tabs: updatedTabs,
            accounts: Array.from(knownGoogleAccounts.values())
          } 
        }));
      }

      return newTab.id;
    }

    if (target === "chatgpt") {
      const isCleanChatGptTab = (t) => {
        const u = (t.url || t.pendingUrl || '').toLowerCase();
        return /^https?:\/\/(?:chatgpt\.com|chat\.openai\.com)\/?(?:\?.*)?$/i.test(u);
      };

      const availableChatGptTabs = allTabs.filter(t => {
        const u = (t.url || t.pendingUrl || '').toLowerCase();
        return (u.includes("chatgpt.com") || u.includes("chat.openai.com")) && !busyTabs.has(t.id);
      });

      let matchedTab = null;
      if (beiGroupTabIds.size > 0) {
        if (chatSessionMode === 'same_chat') {
          matchedTab = availableChatGptTabs.find(t => beiGroupTabIds.has(t.id));
          if (!matchedTab) {
            matchedTab = availableChatGptTabs.find(t => t.active) || availableChatGptTabs[0];
          }
        } else {
          matchedTab = availableChatGptTabs.find(t => beiGroupTabIds.has(t.id) && isCleanChatGptTab(t)) ||
                       availableChatGptTabs.find(t => beiGroupTabIds.has(t.id));
        }
      } else {
        const safeCandidates = availableChatGptTabs.filter(t => !t.pinned && (!t.groupId || t.groupId === (chrome.tabGroups ? chrome.tabGroups.TAB_GROUP_ID_NONE : -1)));
        if (chatSessionMode === 'same_chat') {
          matchedTab = safeCandidates[0];
        } else {
          matchedTab = safeCandidates.find(t => isCleanChatGptTab(t)) || safeCandidates[0];
        }
      }

      if (matchedTab && matchedTab.id) {
        console.log(`[MythicFrame BEI] Reusing idle ChatGPT tab ${matchedTab.id}.`);
        await organizeTabIntoBEIGroup(matchedTab.id, tabMode, bringTabToFront);
        if (matchedTab.discarded) {
          try {
            await chrome.tabs.reload(matchedTab.id);
            await waitForTabReady(matchedTab.id, 10000);
          } catch (e) {}
        }
        if (chatSessionMode === 'new_chat' && !isCleanChatGptTab(matchedTab)) {
          console.log(`[MythicFrame BEI] 'new_chat' requested: Navigating ChatGPT tab ${matchedTab.id} to clean https://chatgpt.com/...`);
          try {
            await chrome.tabs.update(matchedTab.id, { url: "https://chatgpt.com/" });
            await waitForTabReady(matchedTab.id, 12000);
          } catch (e) {}
        }
        await ensureContentScriptInjected(matchedTab.id, "chatgpt");
        return matchedTab.id;
      }

      console.log(`[MythicFrame BEI Worker] Opening dedicated tab for ChatGPT (Mode: ${tabMode}, Focus: ${bringTabToFront})...`);
      const newChatTabProps = {
        url: "https://chatgpt.com/",
        active: Boolean(bringTabToFront)
      };
      if (primaryBeiWindowId) {
        newChatTabProps.windowId = primaryBeiWindowId;
      }
      const newTab = await chrome.tabs.create(newChatTabProps);
      // Organize into BEI group IMMEDIATELY upon creation
      await organizeTabIntoBEIGroup(newTab.id, tabMode, bringTabToFront);
      await waitForTabReady(newTab.id, 15000);
      await ensureContentScriptInjected(newTab.id, "chatgpt");

      const updatedTabs = await discoverTabs();
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ 
          type: "tabs_list", 
          data: { 
            tabs: updatedTabs,
            accounts: Array.from(knownGoogleAccounts.values())
          } 
        }));
      }

      return newTab.id;
    }

    return null;
  })();

  inFlightTabCreations.set(lockKey, creationPromise);
  try {
    return await creationPromise;
  } finally {
    inFlightTabCreations.delete(lockKey);
  }
}

/**
 * Dispatches prompt execution to tab:
 * 1. Tries standard chrome.tabs.sendMessage with ensureContentScriptInjected
 * 2. If receiving end does not exist, silently reloads the tab in the background to attach fresh listeners
 * 3. If needed, opens a fresh background tab and dispatches
 * 4. 100% eliminates "Receiving end does not exist" failure
 */
async function dispatchPromptToTab(tabId, jobId, target, prompt, timeoutSeconds = 900, accountSlot = 0, images = [], tabMode = 'new_window_group', bringTabToFront = false, aspectRatio = '1:1', quality = 'ultra_original', modelQuality = 'auto', chatSessionMode = 'same_chat', mode = 'image', ownSnippet = '') {
  prompt = applyCleanCutoutDirective(prompt, mode, jobId);
  prompt = await applyKeyColor(prompt, mode, jobId, images);
  prompt = applyNoAiSlopDirective(prompt, mode);
  // Step 1: Attempt direct message dispatch with script injection
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await ensureContentScriptInjected(tabId, target);
      const resp = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('tabs.sendMessage timeout after 4s')), 4000);
        chrome.tabs.sendMessage(tabId, {
          action: "EXECUTE_PROMPT",
          data: { jobId, target, prompt, timeoutSeconds, images, quality, aspectRatio, modelQuality, chatSessionMode, mode, ownSnippet, resolution: activeJobs.get(jobId)?.resolution, format: activeJobs.get(jobId)?.format }
        }, (response) => {
          clearTimeout(timer);
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve(response);
          }
        });
      });
      if (resp && resp.success) {
        return { success: true, method: 'message' };
      }
    } catch (err) {
      console.log(`[MythicFrame BEI] Tab message attempt ${attempt} notice:`, err.message);
      await new Promise(r => setTimeout(r, 400));
    }
  }

  // Before reloading or firing fallbacks, check if a timed-out sendMessage already started the job.
  const alreadyRunning1 = await askTabJobStatus(tabId, jobId);
  if (alreadyRunning1 && alreadyRunning1.running) {
    console.log(`[MythicFrame BEI] Job ${jobId} is already running on tab ${tabId} after sendMessage timeout; skipping reload/retry.`);
    return { success: true, method: 'already_running' };
  }

  // Step 2: Tab reload recovery — if listeners are detached from an older session, reload tab in background
  console.log(`[MythicFrame BEI] Tab ${tabId} message endpoint detached. Reloading tab in background to bind fresh listeners...`);
  try {
    await chrome.tabs.reload(tabId);
    await waitForTabReady(tabId);
    await new Promise(r => setTimeout(r, 1500));
    await ensureContentScriptInjected(tabId, target);
    await new Promise(r => setTimeout(r, 600));

    const resp = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('tabs.sendMessage reload attempt timeout after 4s')), 4000);
      chrome.tabs.sendMessage(tabId, {
        action: "EXECUTE_PROMPT",
        data: { jobId, target, prompt, timeoutSeconds, images, quality, aspectRatio, modelQuality, chatSessionMode, mode, ownSnippet, resolution: activeJobs.get(jobId)?.resolution, format: activeJobs.get(jobId)?.format }
      }, (response) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(response);
        }
      });
    });
    if (resp && resp.success) {
      return { success: true, method: 'reloaded_tab_message' };
    }
  } catch (reloadErr) {
    console.warn(`[MythicFrame BEI] Background tab reload notice:`, reloadErr.message);
  }

  // Step 3: Direct execution fallback via chrome.scripting.executeScript (No uncontrolled recovery tabs)
  const alreadyRunning2 = await askTabJobStatus(tabId, jobId);
  if (alreadyRunning2 && alreadyRunning2.running) {
    console.log(`[MythicFrame BEI] Job ${jobId} is already running on tab ${tabId}; skipping executeScript fallback.`);
    return { success: true, method: 'already_running' };
  }

  console.log(`[MythicFrame BEI] Dispatching via direct executeScript fallback to tab ${tabId}...`);
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: (jId, pText, tSec, imgs, qVal, arVal, mqVal, csMode, mdVal, snip) => {
        if (typeof window.__MYTHIC_BEI_EXECUTE_PROMPT__ === 'function') {
          window.__MYTHIC_BEI_EXECUTE_PROMPT__(jId, pText, tSec, imgs, qVal, arVal, mqVal, 0, csMode, mdVal, snip);
          return { success: true, method: 'global_fn' };
        }
        window.dispatchEvent(new CustomEvent('__MYTHIC_BEI_EXECUTE_PROMPT__', {
          detail: { jobId: jId, prompt: pText, timeoutSeconds: tSec, images: imgs, quality: qVal, aspectRatio: arVal, modelQuality: mqVal, chatSessionMode: csMode, mode: mdVal, ownSnippet: snip }
        }));
        return { success: true, method: 'custom_event' };
      },
      args: [jobId, prompt, timeoutSeconds, images, quality, aspectRatio, modelQuality, chatSessionMode, mode, ownSnippet]
    });

    if (results && results[0] && results[0].result && results[0].result.success) {
      return results[0].result;
    }
    return { success: true, method: 'execute_script_injected' };
  } catch (directErr) {
    throw new Error(`Browser tab execution failed: ${directErr.message || directErr}. Please verify you are logged into Google Gemini or ChatGPT in Chrome.`);
  }
}

function getSlotKey(target, slot) {
  const parsed = (typeof slot === 'number') ? slot : (parseInt(slot, 10) || 0);
  return `${target}:${parsed}`;
}

// ─── PER-TAB WORKERS ─────────────────────────────────────────────────────────
// Every BEI tab is an independent worker with its own FIFO queue and its own chat.
// Tabs on the same account run in parallel; a job is never sent to two tabs.
const tabQueues = new Map();      // tabId -> Array<jobData> (waiting, not started)
const tabStarting = new Set();    // tabIds currently preparing a job (between dequeue and dispatch)
const tabChatState = new Map();   // tabId -> { projectId, turns, badStreak, regenCount, lastPromptHash, lastOutcome, lastAspectRatio, chatId, lastUsedAt }
const slotTabCounts = new Map();  // slotKey -> worker tab count last seen
const cancelledJobIds = new Set(); // recently cancelled jobs (guards the dequeue -> dispatch window)

// Auto new-chat thresholds (same project). A different project ALWAYS gets a new chat.
const CHAT_MAX_TURNS = 12;                 // long threads drift and slow Gemini down
const CHAT_IDLE_RESET_MS = 45 * 60 * 1000; // stale thread after 45 min idle
const CHAT_BAD_STREAK_LIMIT = 2;           // 2 bad results in a row -> fresh chat
const CHAT_REGEN_LIMIT = 2;                // same prompt sent a 3rd time -> fresh chat
const TAB_QUEUE_LIMIT = 16;
const NEXT_JOB_SETTLE_MS = 1200;           // let the page settle before the next queued job

function sendToBridge(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(payload)); } catch (e) {}
  }
}

function rememberCancelled(jobId) {
  if (!jobId) return;
  cancelledJobIds.add(jobId);
  if (cancelledJobIds.size > 200) {
    const first = cancelledJobIds.values().next().value;
    cancelledJobIds.delete(first);
  }
}

function persistTabChatState() {
  if (chrome.storage && chrome.storage.session) {
    try { chrome.storage.session.set({ beiTabChatState: Array.from(tabChatState.entries()) }); } catch (e) {}
  }
}

function restoreTabChatState() {
  if (chrome.storage && chrome.storage.session) {
    try {
      chrome.storage.session.get(['beiTabChatState'], (res) => {
        if (res && Array.isArray(res.beiTabChatState)) {
          for (const [tabId, state] of res.beiTabChatState) {
            if (!tabChatState.has(tabId)) tabChatState.set(tabId, state);
          }
        }
      });
    } catch (e) {}
  }
}
restoreTabChatState();

function hashPrompt(str) {
  const s = String(str || '').trim().toLowerCase().replace(/\s+/g, ' ');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function extractConversationId(url) {
  const u = String(url || '');
  const m = u.match(/\/app\/([a-zA-Z0-9_-]{8,})/) || u.match(/\/c\/([a-zA-Z0-9-]{8,})/);
  return m ? m[1] : null;
}

function isTabWorking(tabId) {
  return busyTabs.has(tabId) || tabStarting.has(tabId);
}

function getTabLoad(tabId) {
  return (isTabWorking(tabId) ? 1 : 0) + ((tabQueues.get(tabId) || []).length);
}

function countSlotLoad(target, slot) {
  const key = getSlotKey(target, slot);
  let n = 0;
  for (const job of activeJobs.values()) {
    if (getSlotKey(job.target, job.accountSlot) === key) n++;
  }
  for (const q of tabQueues.values()) {
    for (const j of q) if (getSlotKey(j.target, j.accountSlot) === key) n++;
  }
  return n;
}

// A slot (account) is busy only when every one of its tabs already has work.
function isSlotBusy(target, slot) {
  const tabs = Math.max(1, slotTabCounts.get(getSlotKey(target, slot)) || 1);
  return countSlotLoad(target, slot) >= tabs;
}

function tabMatchesSlot(tab, target, slot) {
  const u = (tab.url || tab.pendingUrl || '').toLowerCase();
  if (target === 'gemini') {
    if (!u.includes('gemini.google.com')) return false;
    const m = u.match(/\/u\/(\d+)/);
    return (m ? parseInt(m[1], 10) : 0) === slot;
  }
  if (target === 'chatgpt') {
    return u.includes('chatgpt.com') || u.includes('chat.openai.com');
  }
  return false;
}

// Worker tabs for an account: strictly same target + same account slot. Never another account's tab.
async function getWorkerTabs(target, slot) {
  const parsed = (typeof slot === 'number') ? slot : (parseInt(slot, 10) || 0);
  const allTabs = await chrome.tabs.query({});
  let beiGroupIds = new Set();
  if (chrome.tabGroups) {
    try {
      const groups = await chrome.tabGroups.query({ title: 'MythicFrame BEI' });
      beiGroupIds = new Set((groups || []).map(g => g.id));
    } catch (e) {}
  }
  const noGroup = chrome.tabGroups ? chrome.tabGroups.TAB_GROUP_ID_NONE : -1;
  const matches = allTabs.filter(t => t.id && !t.pinned && tabMatchesSlot(t, target, parsed));
  const inBeiGroup = matches.filter(t => beiGroupIds.has(t.groupId));
  // Prefer tabs inside the BEI group; otherwise only ungrouped tabs (never the user's own tab groups).
  const workers = inBeiGroup.length > 0 ? inBeiGroup : matches.filter(t => !t.groupId || t.groupId === noGroup);
  slotTabCounts.set(getSlotKey(target, parsed), workers.length);
  return workers;
}

// Least-loaded tab wins; on a tie prefer the tab whose chat already belongs to this project.
function pickTabForJob(tabs, job) {
  const project = job.projectId || 'default';
  const sameProject = (id) => ((tabChatState.get(id) || {}).projectId === project ? 1 : 0);
  const sorted = [...tabs].sort((a, b) =>
    (getTabLoad(a.id) - getTabLoad(b.id)) ||
    (sameProject(b.id) - sameProject(a.id)) ||
    (a.id - b.id)
  );
  return sorted[0].id;
}

/**
 * Decides whether the job continues the tab's current chat or starts a fresh one.
 * Returns [mode, reason]. Different project => always a new chat.
 */
function decideChatMode(tab, job) {
  const project = job.projectId || 'default';
  const s = tabChatState.get(tab.id);
  if (job.chatSessionMode === 'new_chat') return ['new_chat', 'caller requested a new chat'];
  if (!s) return ['new_chat', 'no tracked chat on this tab yet'];
  if (s.projectId !== project) return ['new_chat', `different project (${s.projectId} -> ${project})`];

  const currentConv = extractConversationId(tab.url || tab.pendingUrl);
  if (s.chatId && currentConv && currentConv !== s.chatId) return ['new_chat', 'tab was moved to another conversation'];
  if (s.lastOutcome === 'refused') return ['new_chat', 'last result was a safety/policy refusal'];
  if (s.lastOutcome === 'stuck') return ['new_chat', 'last generation got stuck or timed out'];
  if (s.badStreak >= CHAT_BAD_STREAK_LIMIT) return ['new_chat', `${s.badStreak} bad results in a row`];
  if (s.lastPromptHash === hashPrompt(job.prompt) && (s.regenCount + 1) >= CHAT_REGEN_LIMIT) {
    return ['new_chat', 'same prompt re-sent repeatedly (results not accepted)'];
  }
  if (s.turns >= CHAT_MAX_TURNS) return ['new_chat', `chat reached ${s.turns} turns (context drift)`];
  if (s.lastUsedAt && (Date.now() - s.lastUsedAt) > CHAT_IDLE_RESET_MS) return ['new_chat', 'chat idle for 45+ min'];
  if (s.lastAspectRatio && job.aspectRatio && s.lastAspectRatio !== job.aspectRatio) {
    return ['new_chat', `aspect ratio changed (${s.lastAspectRatio} -> ${job.aspectRatio}); Gemini tends to repeat the previous ratio in a thread`];
  }
  return ['same_chat', 'same project, chat healthy'];
}

/** Start of the prompt as words only; the content script checks the chat's last message contains it. */
function promptSnippet(prompt) {
  return String(prompt || '').toLowerCase().replace(/[^a-z0-9а-яё]+/gi, ' ').trim().slice(0, 50).trim();
}

function noteChatTurn(tabId, job, chatMode) {
  const now = Date.now();
  const h = hashPrompt(job.prompt);
  let s = tabChatState.get(tabId);
  if (chatMode === 'new_chat' || !s) {
    s = { projectId: job.projectId || 'default', turns: 0, badStreak: 0, regenCount: 0, lastPromptHash: null, lastOutcome: null, lastAspectRatio: null, chatId: null, createdAt: now };
  }
  s.regenCount = (s.lastPromptHash === h) ? (s.regenCount || 0) + 1 : 0;
  s.lastPromptHash = h;
  s.lastPromptSnippet = promptSnippet(job.prompt);
  s.turns = (s.turns || 0) + 1;
  s.lastUsedAt = now;
  s.lastAspectRatio = job.aspectRatio || s.lastAspectRatio;
  s.lastOutcome = 'running';
  tabChatState.set(tabId, s);
  persistTabChatState();
}

function classifyFailure(text) {
  const t = String(text || '');
  if (/polic|safety|guideline|can['’]?t (help|create|generate|make)|unable to (create|generate|make)|not able to (create|generate)|refus|violat|blocked|not allowed/i.test(t)) return 'refused';
  if (/stuck|no output|timed? ?out|timeout/i.test(t)) return 'stuck';
  return 'failed';
}

// outcome: 'success' | 'failed' | 'rate_limited' | 'user_cancelled' | 'text'
function recordTabOutcome(tabId, outcome, errorText = '') {
  const s = tabChatState.get(tabId);
  if (!s) return;
  s.lastUsedAt = Date.now();
  if (outcome === 'success') {
    s.badStreak = 0;
    s.lastOutcome = 'success';
  } else if (outcome === 'rate_limited') {
    s.lastOutcome = 'rate_limited'; // account quota, not the chat's fault
  } else if (outcome === 'user_cancelled') {
    s.lastOutcome = 'cancelled';
  } else if (outcome === 'text') {
    if (s.lastOutcome === 'running') s.lastOutcome = 'success';
  } else {
    s.lastOutcome = classifyFailure(errorText);
    s.badStreak = (s.badStreak || 0) + 1;
  }
  tabChatState.set(tabId, s);
  persistTabChatState();
}

/** Ends an active job: unlocks its tab, records the chat outcome, starts that tab's next job. */
function finishJob(jobId, outcome, errorText = '') {
  const job = activeJobs.get(jobId);
  if (!job) return null;
  activeJobs.delete(jobId);
  persistSessionJobs();
  if (job.tabId) {
    releaseTab(job.tabId);
    recordTabOutcome(job.tabId, job.isText ? 'text' : outcome, errorText);
    const tabId = job.tabId;
    setTimeout(() => processTabQueue(tabId), NEXT_JOB_SETTLE_MS);
  }
  return job;
}

function stopGenerationOnTab(tabId, jobId) {
  if (!tabId) return;
  try {
    chrome.tabs.sendMessage(tabId, { action: "CANCEL_GENERATION", data: { jobId } }, () => { void chrome.runtime.lastError; });
  } catch (e) {}
  if (chrome.scripting && chrome.scripting.executeScript) {
    chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        if (typeof window.__MYTHIC_BEI_CANCEL__ === 'function') window.__MYTHIC_BEI_CANCEL__();
        if (typeof window.__MYTHIC_BEI_CLICK_STOP_BUTTON__ === 'function') window.__MYTHIC_BEI_CLICK_STOP_BUTTON__();
        const btns = document.querySelectorAll("button[aria-label*='Stop' i], button.stop-button, [aria-label*='Stop response' i]");
        for (const b of btns) { if (b && !b.disabled) b.click(); }
      }
    }).catch(() => {});
  }
}

function removeQueuedJob(jobId) {
  for (const [tabId, q] of tabQueues.entries()) {
    const idx = q.findIndex(j => j.jobId === jobId);
    if (idx !== -1) {
      q.splice(idx, 1);
      return tabId;
    }
  }
  return null;
}

/** Puts a job on exactly one worker tab's queue (opening a tab only if the account has none). */
async function routeJobToTab(job) {
  if (networkOffline && !(await checkNetwork("new job while offline"))) throw new Error(OFFLINE_MESSAGE);
  const tabs = await getWorkerTabs(job.target, job.accountSlot);
  let tabId;
  if (tabs.length === 0) {
    tabId = await findOrCreateTab(job.target, job.accountSlot, job.tabMode, job.bringTabToFront, 'same_chat', job.tabSessionId, job.dispatchMode);
    if (!tabId) throw new Error(`No browser tab found or created for target: ${job.target} (slot: ${job.accountSlot})`);
    slotTabCounts.set(getSlotKey(job.target, job.accountSlot), 1);
  } else {
    tabId = pickTabForJob(tabs, job);
  }

  if (!tabQueues.has(tabId)) tabQueues.set(tabId, []);
  const q = tabQueues.get(tabId);
  if (q.length >= TAB_QUEUE_LIMIT) {
    throw new Error(`Tab queue full for ${job.target} (slot ${job.accountSlot}, tab ${tabId}).`);
  }
  q.push(job);
  protectTab(tabId);

  const ahead = q.length - 1 + (isTabWorking(tabId) ? 1 : 0);
  if (ahead > 0) {
    emitAuditLog('JOB_QUEUED', `Queued job ${job.jobId} on tab ${tabId} (${ahead} ahead, project: ${job.projectId})`, {
      jobId: job.jobId, tabId, target: job.target, accountSlot: job.accountSlot,
      email: maskEmail(tabEmailsCache.get(tabId)), isBatch: job.dispatchMode === 'multi'
    });
    sendToBridge({
      type: "GENERATION_PROGRESS",
      data: { jobId: job.jobId, step: 'queued', position: ahead, detail: `Queued on tab ${tabId} (${ahead} job(s) ahead)...`, timestamp: Date.now() }
    });
  }
  processTabQueue(tabId);
  return tabId;
}

// ─── BACKGROUND MODE: keep worker tabs running while hidden / minimized ──────
// Chrome stops rendering hidden, covered and minimized tabs (no lazy images, no IntersectionObserver,
// timers throttled), so Gemini stalls until the user switches back to the tab. Modes:
//   'debugger' (default): while a tab has work, attach chrome.debugger and enable focus emulation.
//                         Chrome then renders the tab as visible + focused even when minimized.
//                         Falls back to window assist if the debugger cannot attach or is cancelled.
//   'assist':             no debugger; when a hidden job stops progressing, restore the window and
//                         switch to the worker tab (undone when the tab goes idle, if untouched).
//   'off':                never touch windows (old behavior).
let backgroundMode = 'debugger';
const keepVisibleTabs = new Set();   // tabIds with focus emulation on
const tabIdleTimers = new Map();     // tabId -> { visible, discard } timeout ids
const assistedWindows = new Map();   // windowId -> { tabId, prevTabId, wasMinimized }
const windowStates = new Map();      // windowId -> last non-minimized state ('normal' | 'maximized')
let debuggerBlockedUntil = 0;
const KEEP_VISIBLE_RELEASE_MS = 30000;      // detach (removes the debugger banner) 30s after a tab goes idle
const DISCARD_PROTECT_RELEASE_MS = 120000;  // let the browser sleep an idle tab again after 2 min
const STALL_PRE_SUBMIT_MS = 25000;
const STALL_SUBMITTED_MS = 75000;

try {
  chrome.storage.local.get(['mythicBackgroundMode'], (res) => {
    const m = res && res.mythicBackgroundMode;
    if (m === 'debugger' || m === 'assist' || m === 'off') backgroundMode = m;
  });
} catch (e) {}

function setBackgroundMode(mode) {
  const m = String(mode || '').toLowerCase();
  if (!['debugger', 'assist', 'off'].includes(m) || m === backgroundMode) return;
  backgroundMode = m;
  try { chrome.storage.local.set({ mythicBackgroundMode: m }); } catch (e) {}
  emitAuditLog('BACKGROUND_MODE', `Background tab mode set to "${m}"`, {});
  if (m !== 'debugger') for (const tabId of Array.from(keepVisibleTabs)) releaseTabVisible(tabId);
}

/** Restores a minimized window (focused:true alone never does on Windows), then focuses it. */
async function focusWindow(windowId) {
  if (!windowId) return;
  try {
    const win = await chrome.windows.get(windowId);
    if (win && win.state === 'minimized') {
      await chrome.windows.update(windowId, { state: windowStates.get(windowId) || 'normal' });
    }
  } catch (e) {}
  try { await chrome.windows.update(windowId, { focused: true }); } catch (e) {}
}

function rememberWindowState(windowId) {
  if (!windowId) return;
  chrome.windows.get(windowId).then(win => {
    if (win && (win.state === 'normal' || win.state === 'maximized')) windowStates.set(windowId, win.state);
  }).catch(() => {});
}

function debuggerSend(tabId, method, params = {}) {
  return new Promise((resolve, reject) => {
    try {
      chrome.debugger.sendCommand({ tabId }, method, params, (res) => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message)); else resolve(res);
      });
    } catch (e) { reject(e); }
  });
}

/** Focus emulation keeps the tab "visible" (rendering, observers, unthrottled timers) while hidden or minimized. */
async function keepTabVisible(tabId) {
  if (backgroundMode !== 'debugger' || !chrome.debugger || Date.now() < debuggerBlockedUntil) return false;
  if (keepVisibleTabs.has(tabId)) {
    try { await debuggerSend(tabId, 'Page.setWebLifecycleState', { state: 'active' }); } catch (e) {}
    return true;
  }
  try {
    const attachErr = await new Promise((resolve) => {
      chrome.debugger.attach({ tabId }, '1.3', () => {
        const err = chrome.runtime.lastError;
        resolve(err ? err.message : null);
      });
    });
    // After a service-worker restart our old session may still be attached: reuse it if it answers.
    await debuggerSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }).catch((e) => {
      throw new Error(attachErr || e.message);
    });
    try { await debuggerSend(tabId, 'Page.setWebLifecycleState', { state: 'active' }); } catch (e) {}
    keepVisibleTabs.add(tabId);
    emitAuditLog('KEEP_VISIBLE_ON', `Tab ${tabId} kept active in the background (focus emulation)`, { tabId, email: maskEmail(tabEmailsCache.get(tabId)) });
    return true;
  } catch (e) {
    emitAuditLog('KEEP_VISIBLE_FAILED', `Could not keep tab ${tabId} active in the background (${e.message}); window assist will be used if it stalls`, { tabId });
    return false;
  }
}

async function releaseTabVisible(tabId) {
  if (!keepVisibleTabs.has(tabId)) return;
  keepVisibleTabs.delete(tabId);
  try { await debuggerSend(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: false }); } catch (e) {}
  try { chrome.debugger.detach({ tabId }, () => void chrome.runtime.lastError); } catch (e) {}
  emitAuditLog('KEEP_VISIBLE_OFF', `Tab ${tabId} idle: released background keep-active`, { tabId });
}

if (chrome.debugger && chrome.debugger.onDetach) {
  chrome.debugger.onDetach.addListener((source, reason) => {
    const tabId = source && source.tabId;
    if (!tabId || !keepVisibleTabs.has(tabId)) return;
    keepVisibleTabs.delete(tabId);
    if (reason === 'canceled_by_user') {
      debuggerBlockedUntil = Date.now() + 30 * 60000;
      emitAuditLog('KEEP_VISIBLE_CANCELLED', 'Debugger banner was cancelled: background keep-active paused for 30 min, window assist is used instead', { tabId });
    } else if (getTabLoad(tabId) > 0) {
      setTimeout(() => keepTabVisible(tabId), 1000);
    }
  });
}

function clearTabIdle(tabId) {
  const t = tabIdleTimers.get(tabId);
  if (t) { clearTimeout(t.visible); clearTimeout(t.discard); tabIdleTimers.delete(tabId); }
}

/** Tab has queued or running work: never let the browser sleep it. */
function protectTab(tabId) {
  clearTabIdle(tabId);
  chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
}

/** Called right before a job starts on the tab. Returns true when focus emulation is active. */
async function markTabBusy(tabId) {
  protectTab(tabId);
  return keepTabVisible(tabId);
}

/** Called when the tab's queue is empty and nothing runs: release keep-active, undo window assist, allow sleep later. */
function markTabIdle(tabId) {
  if (getTabLoad(tabId) > 0 || tabIdleTimers.has(tabId)) return;
  endWindowAssist(tabId);
  tabIdleTimers.set(tabId, {
    visible: setTimeout(() => { if (getTabLoad(tabId) === 0) releaseTabVisible(tabId); }, KEEP_VISIBLE_RELEASE_MS),
    discard: setTimeout(() => {
      tabIdleTimers.delete(tabId);
      if (getTabLoad(tabId) === 0) chrome.tabs.update(tabId, { autoDiscardable: true }).catch(() => {});
    }, DISCARD_PROTECT_RELEASE_MS)
  });
}

/** Real page visibility from the isolated world (page_visibility.js only spoofs the MAIN world). */
function getRealVisibility(tabId) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('unresponsive'), 2000);
    try {
      chrome.tabs.sendMessage(tabId, { action: 'PAGE_VISIBILITY' }, (res) => {
        clearTimeout(timer);
        void chrome.runtime.lastError;
        resolve(res && res.state ? res.state : 'unknown');
      });
    } catch (e) { clearTimeout(timer); resolve('unknown'); }
  });
}

/** Restores the window from minimized and activates the worker tab (fallback when the debugger is unavailable). */
async function assistWindow(tabId, jobId, reason) {
  if (backgroundMode === 'off') return false;
  let tab, win;
  try { tab = await chrome.tabs.get(tabId); win = await chrome.windows.get(tab.windowId); } catch (e) { return false; }
  const wasMinimized = win.state === 'minimized';
  if (!assistedWindows.has(win.id)) {
    let prevTabId = null;
    if (!tab.active) {
      try { const [act] = await chrome.tabs.query({ active: true, windowId: win.id }); prevTabId = act ? act.id : null; } catch (e) {}
    }
    assistedWindows.set(win.id, { tabId, prevTabId, wasMinimized });
  }
  try { await chrome.tabs.update(tabId, { active: true }); } catch (e) {}
  await focusWindow(win.id);
  emitAuditLog('WINDOW_ASSIST', `Brought tab ${tabId} to the front for job ${jobId} (${reason}${wasMinimized ? ', window was minimized' : ''})`, {
    jobId, tabId, email: maskEmail(tabEmailsCache.get(tabId))
  });
  return true;
}

/** Puts the user's previous tab back (and re-minimizes) once the assisted tab is idle, unless the user is using the window. */
async function endWindowAssist(tabId) {
  for (const [winId, a] of Array.from(assistedWindows.entries())) {
    if (a.tabId !== tabId) continue;
    assistedWindows.delete(winId);
    try {
      const win = await chrome.windows.get(winId);
      if (!win || win.focused) continue;
      const [act] = await chrome.tabs.query({ active: true, windowId: winId });
      if (!act || act.id !== tabId) continue;
      if (a.prevTabId) await chrome.tabs.update(a.prevTabId, { active: true }).catch(() => {});
      if (a.wasMinimized) await chrome.windows.update(winId, { state: 'minimized' }).catch(() => {});
    } catch (e) {}
  }
}

/** Stall watchdog. Escalates per stalled job, 40s apart: keep-active -> bring tab to front -> reload an unresponsive page
 *  (reload recovery then resumes the job). A tab that stops answering also triggers an internet check. */
const STALL_ESCALATE_MS = 40000;
let stallWatchdogBusy = false;
setInterval(async () => {
  if (stallWatchdogBusy || backgroundMode === 'off' || activeJobs.size === 0 || networkOffline) return;
  stallWatchdogBusy = true;
  try {
    for (const [jobId, job] of Array.from(activeJobs.entries())) {
      if (!job.tabId) continue;
      const since = Date.now() - (job.lastStepAt || job.startedAt || Date.now());
      const limit = job.submitted ? STALL_SUBMITTED_MS : STALL_PRE_SUBMIT_MS;
      if (since < limit) continue;
      if (job.assistedAt && Date.now() - job.assistedAt < STALL_ESCALATE_MS) continue;
      const vis = await getRealVisibility(job.tabId);
      if (vis === 'unresponsive' || vis === 'unknown') {
        if (!(await checkNetwork(`tab ${job.tabId} stopped responding during job ${jobId}`))) return;
      }
      let foreground = false;
      try {
        const tab = await chrome.tabs.get(job.tabId);
        const win = await chrome.windows.get(tab.windowId);
        foreground = tab.active && win.state !== 'minimized';
      } catch (e) { continue; }
      // Genuinely on screen and answering: Gemini is just slow, nothing to fix.
      if (vis === 'visible' && foreground && !keepVisibleTabs.has(job.tabId)) continue;
      if (!activeJobs.has(jobId)) continue;

      job.assistedAt = Date.now();
      const stage = job.stallStage || 0;
      const where = `${Math.round(since / 1000)}s at step "${job.lastStep || 'start'}" (page: ${vis})`;
      if (stage === 0 && !keepVisibleTabs.has(job.tabId) && !foreground) {
        job.stallStage = 1;
        if (await keepTabVisible(job.tabId)) {
          emitAuditLog('STALL_DETECTED', `Job ${jobId} stalled ${where} while hidden; tab ${job.tabId} kept active via focus emulation`, { jobId, tabId: job.tabId });
          continue;
        }
      }
      if (stage <= 1 && !foreground) {
        job.stallStage = 2;
        emitAuditLog('STALL_DETECTED', `Job ${jobId} stalled ${where}; switching to tab ${job.tabId} and restoring the window`, { jobId, tabId: job.tabId });
        await assistWindow(job.tabId, jobId, 'stalled');
        continue;
      }
      // Never reload once the prompt is sent: the reload lost GIF jobs mid-generation (page busy, not dead).
      if (stage <= 2 && vis === 'unresponsive' && !job.stallReloaded && !job.dispatching && !job.isText && !job.submitted) {
        job.stallStage = 3;
        job.stallReloaded = true;
        emitAuditLog('STALL_RELOAD', `Job ${jobId} stalled ${where} and the page stopped responding; reloading tab ${job.tabId} to resume`, { jobId, tabId: job.tabId });
        chrome.tabs.reload(job.tabId).catch(() => {});
        continue;
      }
      job.stallStage = Math.max(stage, 2);
    }
  } finally {
    stallWatchdogBusy = false;
  }
}, 5000);

// ─── NETWORK: detect "no internet" and pause instead of burning retries ──────
const OFFLINE_MESSAGE = 'INTERNET_UNREACHABLE: Gemini/ChatGPT cannot be reached because this computer has no working internet connection. Ask the user to check their internet (Wi-Fi, cable, VPN, proxy). Queued jobs are paused and resume automatically when the connection returns.';
let networkOffline = false;
let networkOfflineSince = 0;
let networkPollTimer = null;
let networkCheckPromise = null;

async function probeInternet() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  for (const url of ['https://www.gstatic.com/generate_204', 'https://www.google.com/generate_204', 'https://www.cloudflare.com/cdn-cgi/trace']) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    try {
      await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
      clearTimeout(t);
      return true;
    } catch (e) { clearTimeout(t); }
  }
  return false;
}

/** Probes connectivity; flips the offline state when it changes. Resolves true when online. */
function checkNetwork(reason) {
  if (networkCheckPromise) return networkCheckPromise;
  networkCheckPromise = probeInternet().then((ok) => {
    if (!ok && !networkOffline) setNetworkOffline(reason);
    else if (ok && networkOffline) setNetworkOnline();
    return ok;
  }).finally(() => { networkCheckPromise = null; });
  return networkCheckPromise;
}

function setNetworkOffline(reason) {
  networkOffline = true;
  networkOfflineSince = Date.now();
  emitAuditLog('NETWORK_OFFLINE', `Internet not reachable (${reason}); pausing queues and failing running jobs`, {});
  sendToBridge({ type: 'NETWORK_STATUS', data: { online: false, since: networkOfflineSince, reason, message: OFFLINE_MESSAGE } });
  for (const [jobId] of Array.from(activeJobs.entries())) {
    finishJob(jobId, 'failed', OFFLINE_MESSAGE);
    sendToBridge({ type: 'GENERATION_FAILED', data: { jobId, error: OFFLINE_MESSAGE, networkOffline: true } });
  }
  if (!networkPollTimer) networkPollTimer = setInterval(() => { checkNetwork('poll'); }, 10000);
}

function setNetworkOnline() {
  const downFor = Date.now() - networkOfflineSince;
  networkOffline = false;
  networkOfflineSince = 0;
  if (networkPollTimer) { clearInterval(networkPollTimer); networkPollTimer = null; }
  emitAuditLog('NETWORK_ONLINE', `Internet reachable again after ${formatDuration(downFor)}; resuming queues`, {});
  sendToBridge({ type: 'NETWORK_STATUS', data: { online: true } });
  for (const [tabId, q] of tabQueues.entries()) {
    if (q.length > 0) setTimeout(() => processTabQueue(tabId), 500);
  }
}

self.addEventListener('offline', () => { checkNetwork('browser reported offline'); });
self.addEventListener('online', () => { if (networkOffline) checkNetwork('browser reported online'); });

/** Jobs waiting on a limited account's tabs move to another account (or fail fast if all are limited). */
function rerouteQueuedJobsOffSlot(target, slot) {
  const moved = [];
  for (const [tabId, q] of tabQueues.entries()) {
    const keep = [];
    for (const job of q) {
      if (job.target === target && job.accountSlot === slot) moved.push(job); else keep.push(job);
    }
    if (keep.length !== q.length) tabQueues.set(tabId, keep);
  }
  for (const job of moved) {
    const choice = target === 'gemini' ? chooseGeminiAccount(slot, job.dispatchMode) : null;
    if (!choice || choice.slot === slot || !rerouteAllowed(job, choice.slot)) {
      sendToBridge({ type: "GENERATION_FAILED", data: { jobId: job.jobId, error: allLimitedMessage(target) } });
      continue;
    }
    emitAuditLog('JOB_REROUTED_LIMIT', `Queued job ${job.jobId} moved from limited slot ${slot} to slot ${choice.slot}`, {
      jobId: job.jobId, target, accountSlot: choice.slot, email: maskEmail(knownGoogleAccounts.get(choice.slot)?.email)
    });
    routeJobToTab({ ...job, accountSlot: choice.slot }).catch(err => {
      sendToBridge({ type: "GENERATION_FAILED", data: { jobId: job.jobId, error: `Re-route after account limit failed: ${err.message || err}` } });
    });
  }
  return moved.length;
}

async function processTabQueue(tabId) {
  if (!tabId || isTabWorking(tabId)) return;
  if (networkOffline) return; // paused; setNetworkOnline() restarts every queue
  const q = tabQueues.get(tabId);
  if (!q || q.length === 0) { markTabIdle(tabId); return; }
  const job = q.shift();

  if (cancelledJobIds.has(job.jobId)) return processTabQueue(tabId);
  if (job.deadline && Date.now() > job.deadline) {
    emitAuditLog('JOB_EXPIRED', `Dropped job ${job.jobId}: expired while waiting in tab ${tabId} queue`, { jobId: job.jobId, tabId, target: job.target, accountSlot: job.accountSlot });
    sendToBridge({ type: "GENERATION_FAILED", data: { jobId: job.jobId, error: 'Job expired while waiting in the tab queue' } });
    return processTabQueue(tabId);
  }

  tabStarting.add(tabId);
  lockTab(tabId);
  try {
    await startJobOnTab(job, tabId);
    tabStarting.delete(tabId);
  } catch (err) {
    tabStarting.delete(tabId);
    const wasCancelled = cancelledJobIds.has(job.jobId);
    if (err.signedOut && !wasCancelled) {
      releaseTab(tabId);
      moveQueueOffSignedOutSlot(job.accountSlot);
      setTimeout(() => processTabQueue(tabId), 200);
      moveJobOffSignedOutSlot(job, job.accountSlot);
      return;
    }
    if (activeJobs.has(job.jobId)) {
      finishJob(job.jobId, wasCancelled ? 'user_cancelled' : 'failed', err.message || String(err));
    } else {
      releaseTab(tabId);
      setTimeout(() => processTabQueue(tabId), 200);
    }
    if (!wasCancelled) {
      sendToBridge({ type: "GENERATION_FAILED", data: { jobId: job.jobId, error: err.message || String(err) } });
    }
  }
}

async function prepareWorkerTab(tab, target, slot, chatMode, tabMode, bringTabToFront) {
  const tabId = tab.id;
  await organizeTabIntoBEIGroup(tabId, tabMode, bringTabToFront);
  // Chrome Memory Saver must never discard a worker tab mid-queue.
  try { await chrome.tabs.update(tabId, { autoDiscardable: false }); } catch (e) {}

  if (tab.discarded) {
    try {
      await chrome.tabs.reload(tabId);
      await waitForTabReady(tabId, 15000);
    } catch (e) {}
  }

  const url = tab.url || tab.pendingUrl || '';
  let navigateTo = null;
  if (target === 'gemini') {
    const inApp = /gemini\.google\.com\/(u\/\d+\/)?app/i.test(url);
    const inThread = /\/app\/[a-zA-Z0-9_-]{8,}/.test(url);
    if (!inApp || (chatMode === 'new_chat' && inThread)) navigateTo = `https://gemini.google.com/u/${slot}/app`;
  } else if (target === 'chatgpt') {
    const isClean = /^https?:\/\/(?:chatgpt\.com|chat\.openai\.com)\/?(?:\?.*)?$/i.test(url);
    if (chatMode === 'new_chat' && !isClean) navigateTo = 'https://chatgpt.com/';
  }
  if (navigateTo) {
    try {
      await chrome.tabs.update(tabId, { url: navigateTo });
      await waitForTabReady(tabId, 15000);
      emitAuditLog('TAB_NAVIGATED', `Navigated tab ${tabId} to ${navigateTo} (${chatMode})`, { tabId, target, accountSlot: slot, email: maskEmail(tabEmailsCache.get(tabId)) });
    } catch (e) {}
  }

  // Ghost Mode: only steal focus when explicitly requested
  if (bringTabToFront) {
    try {
      await chrome.tabs.update(tabId, { active: true });
      const info = await chrome.tabs.get(tabId);
      if (info && info.windowId) { try { await focusWindow(info.windowId); } catch (e) {} }
    } catch (e) {}
  }

  await ensureContentScriptInjected(tabId, target);
}

/** Asks the tab whether it is still watching this job. null = no answer (fresh page / no handler). */
function askTabJobStatus(tabId, jobId) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 2500);
    try {
      chrome.tabs.sendMessage(tabId, { action: 'JOB_STATUS', data: { jobId } }, (resp) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError) resolve(null);
        else resolve(resp || null);
      });
    } catch (e) {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

async function startJobOnTab(job, tabId) {
  const { jobId, target, prompt, fullPrompt, images = [], timeoutSeconds, tabMode, bringTabToFront, quality, aspectRatio, modelQuality, accountSlot, dispatchMode, projectId, source } = job;
  if (cancelledJobIds.has(jobId)) throw new Error('Job was cancelled before it started');

  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch (e) { throw new Error(`Worker tab ${tabId} no longer exists`); }

  rememberWindowState(tab.windowId);
  const kept = await markTabBusy(tabId);
  if (tab.discarded) {
    emitAuditLog('TAB_ASLEEP', `Tab ${tabId} was asleep (discarded to free RAM); reloading it for job ${jobId}`, { jobId, tabId, target, accountSlot });
  }
  if (tab.frozen) {
    emitAuditLog('TAB_FROZEN', `Tab ${tabId} was frozen by the browser before job ${jobId}${kept ? '; unfrozen via focus emulation' : '; bringing it to the front'}`, { jobId, tabId, target, accountSlot });
    if (!kept) await assistWindow(tabId, jobId, 'tab frozen');
  }

  const [chatMode, chatReason] = decideChatMode(tab, job);
  // What this device sent last in the chat; lets the tab spot a chat another device has written into.
  const ownSnippet = chatMode === 'same_chat' ? ((tabChatState.get(tabId) || {}).lastPromptSnippet || '') : '';
  await prepareWorkerTab(tab, target, accountSlot, chatMode, tabMode, bringTabToFront);
  if (cancelledJobIds.has(jobId)) throw new Error('Job was cancelled before it started');

  if (target === 'gemini' && await isWorkerTabSignedOut(tabId, accountSlot)) {
    applySlotAuth(accountSlot, 'signed_out');
    throw Object.assign(new Error(signedOutMessage(accountSlot)), { signedOut: true });
  }

  if (!tabEmailsCache.get(tabId)) {
    try { await extractTabEmail(tabId, target, accountSlot); } catch (e) {}
  }

  activeJobs.set(jobId, {
    tabId, target, prompt, fullPrompt, images, timeoutSeconds, tabMode, bringTabToFront, quality,
    accountSlot, aspectRatio, modelQuality, submitted: false, dispatchMode: dispatchMode || 'single',
    resolution: job.resolution, format: job.format,
    projectId, chatMode, chatReason, receivedAt: job.receivedAt, startedAt: Date.now(),
    source, deadline: job.deadline, tabSessionId: job.tabSessionId, chatSessionMode: job.chatSessionMode, mode: job.mode || 'image',
    limitRerouted: Boolean(job.limitRerouted), allowReroute: job.allowReroute, allowedSlots: job.allowedSlots
  });
  persistSessionJobs();
  noteChatTurn(tabId, job, chatMode);

  emitAuditLog("PROMPT_DISPATCHED", `Dispatched prompt to ${target} tab ${tabId} (slot ${accountSlot}, chat: ${chatMode} - ${chatReason}, project: ${projectId}, source: ${source || 'unknown'}, batch: ${dispatchMode === 'multi'})`, {
    jobId, tabId, target, accountSlot,
    email: maskEmail(tabEmailsCache.get(tabId)),
    promptSummary: prompt ? prompt.slice(0, 50) + (prompt.length > 50 ? '...' : '') : '',
    promptLength: prompt ? prompt.length : 0,
    isBatch: dispatchMode === 'multi'
  });

  sendToBridge({
    type: "GENERATION_PROGRESS",
    data: {
      jobId,
      step: "tab_routed",
      detail: `Routed to ${target} tab ${tabId} (slot /u/${accountSlot}/, ${chatMode === 'new_chat' ? 'new chat' : 'same chat'}: ${chatReason}, AR: ${aspectRatio})...`,
      timestamp: Date.now()
    }
  });

  const live = activeJobs.get(jobId);
  if (live) { live.dispatching = true; live.lastDispatchAt = Date.now(); }
  try {
    await dispatchPromptToTab(tabId, jobId, target, prompt, timeoutSeconds, accountSlot, images, tabMode, bringTabToFront, aspectRatio, quality, modelQuality, chatMode, job.mode || 'image', ownSnippet);
  } finally {
    const j = activeJobs.get(jobId);
    if (j) { j.dispatching = false; j.lastDispatchAt = Date.now(); }
  }
}

/**
 * Drops queued/running jobs the server no longer tracks (it timed out, was cancelled,
 * or restarted). Prevents stale prompts from being sent minutes later.
 */
function reconcileWithServer(pendingJobIds) {
  if (!Array.isArray(pendingJobIds)) return;
  const pending = new Set(pendingJobIds);
  requeueSavedJobs(pending);
  const now = Date.now();
  const GRACE_MS = 15000;
  for (const [tabId, q] of tabQueues.entries()) {
    for (let i = q.length - 1; i >= 0; i--) {
      const j = q[i];
      if (!pending.has(j.jobId) && (now - (j.receivedAt || 0)) > GRACE_MS) {
        q.splice(i, 1);
        rememberCancelled(j.jobId);
        emitAuditLog('JOB_DROPPED', `Dropped queued job ${j.jobId} on tab ${tabId}: server no longer waiting for it`, { jobId: j.jobId, tabId, target: j.target, accountSlot: j.accountSlot });
      }
    }
  }
  for (const [jobId, job] of Array.from(activeJobs.entries())) {
    if (!pending.has(jobId) && (now - (job.startedAt || job.receivedAt || 0)) > GRACE_MS) {
      rememberCancelled(jobId);
      stopGenerationOnTab(job.tabId, jobId);
      emitAuditLog('JOB_DROPPED', `Stopped job ${jobId} on tab ${job.tabId}: server no longer waiting for it`, { jobId, tabId: job.tabId, target: job.target, accountSlot: job.accountSlot });
      finishJob(jobId, 'failed', 'stuck: server gave up on this job');
    }
  }
}

async function handleBridgeCommand(msg) {
  const { type, data } = msg;

  if (type === "PROJECT_DIR") {
    // Auto-detected by the bridge (it runs inside the MythicFrame folder) unless the user pinned one.
    if (!projectDirManual && data && data.projectDir && data.projectDir !== currentProjectDir) {
      currentProjectDir = data.projectDir;
      chrome.storage?.local?.set({ mythicProjectDir: currentProjectDir });
      console.log(`[MythicFrame BEI] Project folder auto-detected: ${currentProjectDir}`);
    }
    return;
  }

  if (type === "LIST_TABS") {
    const tabs = await discoverTabs();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ 
        type: "tabs_list", 
        data: { 
          tabs,
          accounts: Array.from(knownGoogleAccounts.values())
        } 
      }));
    }
    return;
  }

  if (type === "CLEAR_ACCOUNT_LIMIT") {
    const { target = 'gemini', email, accountSlot } = data || {};
    const slot = accountSlot === undefined || accountSlot === null ? undefined : (parseInt(accountSlot, 10) || 0);
    const cleared = clearAccountLimit(target, { email, slot });
    sendToBridge({ type: "ACCOUNT_LIMIT_CLEARED", data: { success: true, cleared, email: email ? maskEmail(email) : undefined } });
    return;
  }

  if (type === "SET_ACTIVE_TAB") {
    const { target = "gemini", accountSlot = 0, bringTabToFront = false } = data || {};
    applyBlockedEmails(data?.blockedEmails);
    let parsedSlot = (typeof accountSlot === 'number') ? accountSlot : (parseInt(accountSlot, 10) || 0);
    if (isSlotBlocked(parsedSlot)) {
      const allowedSlot = getFirstAllowedSlot(0);
      if (allowedSlot === null) {
        if (data?.jobId) sendToBridge({ type: "GENERATION_FAILED", data: { jobId: data.jobId, error: 'All known browser accounts are blocked by local BEI_BLOCKED_EMAILS restriction.' } });
        return;
      }
      parsedSlot = allowedSlot;
    }
    try {
      const tabId = await findOrCreateTab(target, parsedSlot, 'same_window_group', Boolean(bringTabToFront), 'same_chat');
      if (tabId) {
        if (bringTabToFront) {
          await chrome.tabs.update(tabId, { active: true });
          const tab = await chrome.tabs.get(tabId);
          if (tab && tab.windowId) {
            try { await focusWindow(tab.windowId); } catch (e) {}
          }
        }
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({
            type: "ACTIVE_TAB_SET",
            data: { success: true, tabId, target, accountSlot: parsedSlot }
          }));
        }
      }
    } catch (err) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: "ACTIVE_TAB_SET",
          data: { success: false, error: err.message }
        }));
      }
    }
    return;
  }

  if (type === "SWITCH_AND_VERIFY_TAB") {
    const { target = "gemini", accountSlot = 0, tabId: requestedTabId, reqId, bringTabToFront = false } = data || {};
    applyBlockedEmails(data?.blockedEmails);
    let parsedSlot = (typeof accountSlot === 'number') ? accountSlot : (parseInt(accountSlot, 10) || 0);
    if (isSlotBlocked(parsedSlot)) {
      const allowedSlot = getFirstAllowedSlot(0);
      if (allowedSlot === null) {
        if (data?.jobId) sendToBridge({ type: "GENERATION_FAILED", data: { jobId: data.jobId, error: 'All known browser accounts are blocked by local BEI_BLOCKED_EMAILS restriction.' } });
        return;
      }
      parsedSlot = allowedSlot;
    }
    try {
      let tabId = requestedTabId;
      if (!tabId) {
        tabId = await findOrCreateTab(target, parsedSlot, 'same_window_group', Boolean(bringTabToFront), 'same_chat');
      }
      if (!tabId) throw new Error(`Could not find or open tab for ${target} slot ${parsedSlot}`);

      // Silent Mode: only activate tab / window if explicitly requested
      if (bringTabToFront) {
        await chrome.tabs.update(tabId, { active: true });
        const tab = await chrome.tabs.get(tabId);
        if (tab && tab.windowId) {
          try { await focusWindow(tab.windowId); } catch (e) {}
        }
      }

      await ensureContentScriptInjected(tabId, target);
      await new Promise(r => setTimeout(r, 300));

      // 2. Query tab state & harvest any finished image
      chrome.tabs.sendMessage(tabId, { action: "VERIFY_AND_HARVEST_IMAGE" }, (res) => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr || !res) {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: "TAB_VERIFIED",
              data: {
                reqId,
                success: false,
                tabId,
                target,
                accountSlot: parsedSlot,
                error: (lastErr && lastErr.message) || 'No response from content script'
              }
            }));
          }
        } else {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: "TAB_VERIFIED",
              data: {
                reqId,
                success: true,
                tabId,
                target,
                accountSlot: parsedSlot,
                isGenerating: Boolean(res.isGenerating),
                hasImage: Boolean(res.hasImage),
                image: res.image || null,
                url: res.url,
                title: res.title
              }
            }));
          }
        }
      });
    } catch (err) {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: "TAB_VERIFIED",
          data: { reqId, success: false, error: err.message }
        }));
      }
    }
    return;
  }

  if (type === "FETCH_LIBRARY_ASSETS") {
    const { target = "gemini", accountSlot = 0, limit = 5 } = data || {};
    applyBlockedEmails(data?.blockedEmails);
    let parsedSlot = (typeof accountSlot === 'number') ? accountSlot : (parseInt(accountSlot, 10) || 0);
    if (isSlotBlocked(parsedSlot)) {
      const allowedSlot = getFirstAllowedSlot(0);
      if (allowedSlot === null) {
        if (data?.jobId) sendToBridge({ type: "GENERATION_FAILED", data: { jobId: data.jobId, error: 'All known browser accounts are blocked by local BEI_BLOCKED_EMAILS restriction.' } });
        return;
      }
      parsedSlot = allowedSlot;
    }
    let tempTabId = null;
    try {
      const allTabs = await chrome.tabs.query({});
      let libTab = allTabs.find(t => {
        const u = (t.url || '').toLowerCase();
        return u.includes(`gemini.google.com/u/${parsedSlot}/library`) || (parsedSlot === 0 && u.includes('gemini.google.com/library'));
      });
      if (!libTab) {
        libTab = allTabs.find(t => (t.url || '').toLowerCase().includes('gemini.google.com/library'));
      }
      if (!libTab) {
        libTab = await chrome.tabs.create({
          url: `https://gemini.google.com/u/${parsedSlot}/library`,
          active: false
        });
        tempTabId = libTab.id;
        await waitForTabReady(libTab.id, 15000);
      }
      await ensureContentScriptInjected(libTab.id, "gemini");
      await new Promise(r => setTimeout(r, 1200));

      chrome.tabs.sendMessage(libTab.id, {
        action: "EXTRACT_LIBRARY_ASSETS",
        data: { limit, accountSlot: parsedSlot }
      }, (res) => {
        if (tempTabId) {
          try { chrome.tabs.remove(tempTabId); } catch (e) {}
        }
        if (chrome.runtime.lastError || !res) {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: "LIBRARY_ASSETS_FETCHED",
              data: { success: false, error: (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'No response from library tab.' }
            }));
          }
        } else {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: "LIBRARY_ASSETS_FETCHED",
              data: { success: true, assets: res.assets || [], accountSlot: parsedSlot }
            }));
          }
        }
      });
    } catch (err) {
      if (tempTabId) {
        try { chrome.tabs.remove(tempTabId); } catch (e) {}
      }
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: "LIBRARY_ASSETS_FETCHED",
          data: { success: false, error: err.message }
        }));
      }
    }
    return;
  }

  if (type === "OPEN_TAB") {
    const { target = "gemini", accountSlot = 0, tabMode = 'new_window_group' } = data || {};
    const bringTabToFront = data?.bringTabToFront !== undefined ? Boolean(data.bringTabToFront) : true;
    applyBlockedEmails(data?.blockedEmails);
    let parsedSlot = (typeof accountSlot === 'number') ? accountSlot : (parseInt(accountSlot, 10) || 0);
    if (isSlotBlocked(parsedSlot)) {
      const allowedSlot = getFirstAllowedSlot(0);
      if (allowedSlot === null) {
        if (data?.jobId) sendToBridge({ type: "GENERATION_FAILED", data: { jobId: data.jobId, error: 'All known browser accounts are blocked by local BEI_BLOCKED_EMAILS restriction.' } });
        return;
      }
      parsedSlot = allowedSlot;
    }
    const tabId = await findOrCreateTab(target, parsedSlot, tabMode, bringTabToFront);
    const tabs = await discoverTabs();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ 
        type: "tabs_list", 
        data: { 
          tabs,
          accounts: Array.from(knownGoogleAccounts.values())
        } 
      }));
    }
    return;
  }

  if (type === "EXECUTE_PROMPT") {
    const { jobId, target = "gemini", prompt, projectId = 'default', source = 'unknown', fullPrompt, aspectRatio, modelQuality, timeoutSeconds, images = [], tabMode = 'same_window_group', bringTabToFront = false, chatSessionMode = 'same_chat', mode = 'image', tabSessionId = null, quality = 'ultra_original', dispatchMode = 'single', preferredEmail, email } = data;
    let parsedSlot = (typeof data.accountSlot === 'number') ? data.accountSlot : undefined;
    if (data.cutout === false) markJobNoCutout(jobId);
    if (data.cutout === true) rememberKeyColor(jobId, data.keyColor || {});

    applyTierOverrides(data.proEmails, data.tierOverrides);
    applyBlockedEmails(data?.blockedEmails);
    if (data.backgroundMode) setBackgroundMode(data.backgroundMode);
    if (Array.isArray(data.priorityOrder)) {
      lastAccountPriorityOrder = data.priorityOrder.map(n => parseInt(n, 10)).filter(n => !isNaN(n));
    }

    // Account selection:
    //   1. An account named for this request (preferredEmail / slotExplicit) is honored unless limited.
    //      A project-default account is only a hint.
    //   2. Gemini: Pro accounts first (idle, then busy/queued), then unknown/Free in Settings priority order.
    //      The slot sent by the caller is only a tie-break hint.
    let routeReason = '';
    const targetEmail = (preferredEmail || email || '').trim().toLowerCase();
    if (targetEmail && isEmailBlocked(targetEmail)) {
      const msg = `Account ${maskEmail(targetEmail)} is blocked by local BEI_BLOCKED_EMAILS restriction.`;
      emitAuditLog('ACCOUNT_BLOCKED', `Job ${jobId}: ${msg}`, { jobId, target, email: maskEmail(targetEmail) });
      sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: msg } });
      return;
    }
    let pinnedByEmail = false;
    if (targetEmail) {
      for (const [s, acc] of knownGoogleAccounts.entries()) {
        if (acc && acc.email && acc.email.toLowerCase() === targetEmail) {
          parsedSlot = s;
          pinnedByEmail = true;
          routeReason = `requested account ${maskEmail(acc.email)}`;
          break;
        }
      }
    }
    // A project-default account (mythic_project.json preferredEmail) is only a tie-break hint: Pro-first decides.
    if (pinnedByEmail && data.preferredEmailIsDefault === true && target === 'gemini') pinnedByEmail = false;
    // A slot the caller chose on purpose (slotExplicit) is honoured like a named account.
    if (!pinnedByEmail && data.slotExplicit === true && typeof parsedSlot === 'number' && !isSlotBlocked(parsedSlot)) {
      const acc = knownGoogleAccounts.get(parsedSlot);
      if (acc && acc.email && !isEmailBlocked(acc.email)) {
        pinnedByEmail = true;
        routeReason = `requested slot ${parsedSlot} (${maskEmail(acc.email)})`;
      }
    }
    if (pinnedByEmail && target === 'gemini' && isSlotSignedOut(parsedSlot)) {
      emitAuditLog('ACCOUNT_SKIPPED_SIGNED_OUT', `Job ${jobId}: requested account on ${describeSlot(parsedSlot)} is signed out; using the next best account`, {
        jobId, target, accountSlot: parsedSlot, email: maskEmail(knownGoogleAccounts.get(parsedSlot)?.email)
      });
      pinnedByEmail = false;
    }
    if (pinnedByEmail && target === 'gemini' && isSlotExhausted('gemini', parsedSlot) && isSlotLimitGuessed('gemini', parsedSlot)) {
      // The limit is only our guess: the caller asked for this account, so try it. Success clears
      // the limit; a real limit reply re-marks it with Gemini's reset time.
      emitAuditLog('ACCOUNT_LIMIT_PROBE', `Job ${jobId}: requested account on slot ${parsedSlot} has a guessed limit; trying it anyway`, {
        jobId, target, accountSlot: parsedSlot, email: maskEmail(knownGoogleAccounts.get(parsedSlot)?.email)
      });
    } else if (pinnedByEmail && target === 'gemini' && isSlotExhausted('gemini', parsedSlot)) {
      const until = getSlotLimitUntil('gemini', parsedSlot);
      emitAuditLog('ACCOUNT_SKIPPED_LIMIT', `Job ${jobId}: requested account on slot ${parsedSlot} is at its limit (resets in ${formatDuration(until - Date.now())}); using the next best account`, {
        jobId, target, accountSlot: parsedSlot, email: maskEmail(knownGoogleAccounts.get(parsedSlot)?.email)
      });
      pinnedByEmail = false;
    }
    if (pinnedByEmail && target === 'gemini' && isSlotUnhealthy('gemini', parsedSlot)) {
      emitAuditLog('ACCOUNT_SKIPPED_UNHEALTHY', `Job ${jobId}: requested account on slot ${parsedSlot} failed ${recentSlotFailures('gemini', parsedSlot)}x in the last 30m (stuck / no image); using the next best account`, {
        jobId, target, accountSlot: parsedSlot, email: maskEmail(knownGoogleAccounts.get(parsedSlot)?.email)
      });
      pinnedByEmail = false;
    }
    if (!pinnedByEmail && target === 'gemini') {
      const choice = chooseGeminiAccount(parsedSlot, dispatchMode);
      if (choice) {
        parsedSlot = choice.slot;
        routeReason = `${choice.reason} [accounts: ${choice.summary}]`;
      } else if (Array.from(knownGoogleAccounts.values()).some(a => a && a.email)) {
        // Accounts are known but every one is limited: fail now instead of hitting the limit again.
        const msg = allLimitedMessage('gemini');
        emitAuditLog('ALL_ACCOUNTS_LIMITED', `Job ${jobId}: ${msg}`, { jobId, target });
        sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: msg } });
        return;
      }
    }
    if (parsedSlot === undefined || isSlotBlocked(parsedSlot)) {
      const allowedSlot = getFirstAllowedSlot(0);
      if (allowedSlot === null) {
        const msg = 'All known browser accounts are blocked by local BEI_BLOCKED_EMAILS restriction.';
        emitAuditLog('ALL_ACCOUNTS_BLOCKED', `Job ${jobId}: ${msg}`, { jobId, target });
        sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: msg } });
        return;
      }
      parsedSlot = allowedSlot;
    }
    // Caller restricted which accounts may be used (allowedSlots): never route outside that list.
    const allowedSlots = Array.isArray(data.allowedSlots) && data.allowedSlots.length ? data.allowedSlots : null;
    if (allowedSlots && !allowedSlots.includes(parsedSlot)) {
      const alt = allowedSlots.find(s => !isSlotBlocked(s) && !isSlotExhausted(target, s) && !(target === 'gemini' && isSlotSignedOut(s)));
      if (alt === undefined) {
        const msg = `No allowed account is available (allowedSlots: ${allowedSlots.join(', ')}; blocked, signed out or at their limit). Not using other accounts (not in allowedSlots).`;
        emitAuditLog('ACCOUNT_BLOCKED', `Job ${jobId}: ${msg}`, { jobId, target });
        sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: msg } });
        return;
      }
      routeReason = `restricted to allowedSlots [${allowedSlots.join(', ')}]`;
      parsedSlot = alt;
    }
    if (target === 'gemini' && isSlotSignedOut(parsedSlot)) {
      sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: signedOutMessage(parsedSlot) } });
      return;
    }
    if (target === 'gemini') {
      const chosen = knownGoogleAccounts.get(parsedSlot);
      emitAuditLog('ACCOUNT_SELECTED', `Job ${jobId} -> slot ${parsedSlot} (${getAccountTier(chosen)}): ${routeReason || 'default slot'}`, {
        jobId, target, accountSlot: parsedSlot, email: maskEmail(chosen?.email), isBatch: dispatchMode === 'multi'
      });
    }

    // Multi-Account Mode: Route to an idle account slot when multi mode is active and current slot is busy
    // (Gemini already picked an idle account above when one exists; never move off an explicitly requested email.)
    if (dispatchMode === 'multi' && !pinnedByEmail && target !== 'gemini' && isSlotBusy(target, parsedSlot)) {
      console.log(`[MythicFrame BEI Worker] Multi-Account Mode: Slot ${target}:${parsedSlot} is busy. Finding idle account slot...`);
      const knownSlots = Array.from(knownGoogleAccounts.keys());
      const candidateSlots = knownSlots.length > 0 ? knownSlots : [0, 1, 2, 3];
      const idleSlot = candidateSlots.find(s => !isSlotBlocked(s) && !isSlotBusy(target, s) && !isSlotExhausted(target, s));
      if (idleSlot !== undefined) {
        console.log(`[MythicFrame BEI Worker] Multi-Account Mode: Auto-routed job ${jobId} to idle slot ${idleSlot} for parallel execution!`);
        emitAuditLog('BATCH_SLOT_ASSIGNED', `Auto-routed batch job ${jobId} to idle slot ${idleSlot}`, {
          jobId,
          target,
          accountSlot: idleSlot,
          isBatch: true,
          email: maskEmail(knownGoogleAccounts.get(idleSlot)?.email)
        });
        parsedSlot = idleSlot;
      }
    }

    // Per-tab queues: the job goes to exactly ONE worker tab of this account (least loaded).
    // Tabs of the same account work in parallel; each tab runs its own queue in order.
    const receivedAt = Date.now();
    const jobData = {
      jobId, target, prompt, fullPrompt, aspectRatio, modelQuality, accountSlot: parsedSlot, timeoutSeconds, images,
      tabMode, bringTabToFront, chatSessionMode, mode, tabSessionId, quality, dispatchMode,
      projectId: projectId || 'default', source, receivedAt,
      allowReroute: data.allowReroute !== false, allowedSlots: allowedSlots || undefined,
      resolution: data.resolution || undefined, format: data.format || undefined,
      deadline: receivedAt + 30 * 60 * 1000 // hard safety net; the server normally cancels much earlier
    };
    try {
      await routeJobToTab(jobData);
    } catch (err) {
      removeQueuedJob(jobId);
      sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: err.message || String(err) } });
    }
    return;
  }

  if (type === "EDITOR_ACTION") {
    const { jobId, target = "gemini", action = "isolate_object", prompt = "", images = [], coordinates = null, maskStrokes = [], hexColor = "", accountSlot = 0, timeoutSeconds = 180, tabMode = 'same_window_group', bringTabToFront = false } = data || {};
    applyBlockedEmails(data?.blockedEmails);
    let parsedSlot = (typeof accountSlot === 'number') ? accountSlot : (parseInt(accountSlot, 10) || 0);
    if (isSlotBlocked(parsedSlot)) {
      const allowedSlot = getFirstAllowedSlot(0);
      if (allowedSlot === null) {
        if (jobId) sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: 'All known browser accounts are blocked by local BEI_BLOCKED_EMAILS restriction.' } });
        return;
      }
      parsedSlot = allowedSlot;
    }

    let tabId = null;
    try {
      // Without an image the edit targets this account's open chat, so another account can't do it.
      ({ tabId, slot: parsedSlot } = await findSignedInTab(target, parsedSlot, tabMode, bringTabToFront, images.length > 0));
      if (!tabId) throw new Error(`No browser tab found for ${target} slot ${parsedSlot}`);

      lockTab(tabId);
      activeJobs.set(jobId, { tabId, target, prompt, accountSlot: parsedSlot, isEditorAction: true, startedAt: Date.now() });

      chrome.tabs.sendMessage(tabId, {
        action: "EDITOR_ACTION",
        data: { jobId, action, prompt, images, coordinates, maskStrokes, hexColor, timeoutSeconds }
      }, () => {
        if (chrome.runtime.lastError) {
          console.warn("[MythicFrame BEI] Direct message warning for editor action:", chrome.runtime.lastError);
        }
      });
    } catch (err) {
      if (tabId) releaseTab(tabId);
      activeJobs.delete(jobId);
      sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: err.message || String(err) } });
    }
    return;
  }

  if (type === "EXECUTE_TEXT_PROMPT") {
    const { jobId, target = "gemini", prompt, accountSlot = 0, timeoutSeconds = 60, tabMode = 'new_window_group', bringTabToFront = false, images = [] } = data;
    applyBlockedEmails(data?.blockedEmails);
    let parsedSlot = (typeof accountSlot === 'number') ? accountSlot : (parseInt(accountSlot, 10) || 0);
    if (isSlotBlocked(parsedSlot)) {
      const allowedSlot = getFirstAllowedSlot(0);
      if (allowedSlot === null) {
        if (data?.jobId) sendToBridge({ type: "GENERATION_FAILED", data: { jobId: data.jobId, error: 'All known browser accounts are blocked by local BEI_BLOCKED_EMAILS restriction.' } });
        return;
      }
      parsedSlot = allowedSlot;
    }

    let tabId = null;
    try {
      // In text mode, reuse current active tab
      ({ tabId, slot: parsedSlot } = await findSignedInTab(target, parsedSlot, tabMode, bringTabToFront, true));
      if (!tabId) throw new Error(`No browser tab found for ${target} slot ${parsedSlot}`);

      lockTab(tabId);
      activeJobs.set(jobId, { tabId, target, prompt, accountSlot: parsedSlot, isText: true, startedAt: Date.now() });

      chrome.tabs.sendMessage(tabId, {
        action: "EXECUTE_TEXT_PROMPT",
        data: { jobId, prompt, timeoutSeconds, images }
      }, (res) => {
        if (chrome.runtime.lastError) {
          console.warn("[MythicFrame BEI] Direct message warning for text prompt:", chrome.runtime.lastError);
        }
      });
    } catch (err) {
      if (tabId) releaseTab(tabId);
      activeJobs.delete(jobId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: "TEXT_FAILED",
          data: { jobId, error: err.message || String(err) }
        }));
      }
    }
    return;
  }

  if (type === "RESET_SESSION") {
    const { target = "gemini", accountSlot = 0 } = data || {};
    applyBlockedEmails(data?.blockedEmails);
    let parsedSlot = (typeof accountSlot === 'number') ? accountSlot : (parseInt(accountSlot, 10) || 0);
    if (isSlotBlocked(parsedSlot)) {
      const allowedSlot = getFirstAllowedSlot(0);
      if (allowedSlot === null) {
        if (data?.jobId) sendToBridge({ type: "GENERATION_FAILED", data: { jobId: data.jobId, error: 'All known browser accounts are blocked by local BEI_BLOCKED_EMAILS restriction.' } });
        return;
      }
      parsedSlot = allowedSlot;
    }
    const tabs = await discoverTabs();
    const matched = tabs.find(t => t.target === target && t.accountSlot === parsedSlot);
    // Never navigate a tab that has a job on it: another client's reset-session moved the tab
    // away mid-job (after the reference upload), so the prompt went out without its reference.
    const busyJob = matched && Array.from(activeJobs.values()).find(j => j.tabId === matched.tabId);
    if (matched && (busyJob || busyTabs.has(matched.tabId))) {
      console.log(`[MythicFrame BEI] reset-session skipped: tab ${matched.tabId} is running job ${busyJob ? busyJob.jobId : '(busy)'}. The next job opens its own new chat.`);
      emitAuditLog('RESET_SKIPPED', `reset-session skipped for busy tab ${matched.tabId}`, { tabId: matched.tabId, accountSlot: parsedSlot });
      return;
    }
    if (matched) {
      console.log(`[MythicFrame BEI] Resetting tab ${matched.tabId} to clean /u/${parsedSlot}/app on session clear...`);
      try {
        await chrome.tabs.update(matched.tabId, { url: `https://gemini.google.com/u/${parsedSlot}/app` });
      } catch (e) {}
    }
    return;
  }

  if (type === "SCAN_ACCOUNTS") {
    console.log("[MythicFrame BEI Worker] Received command SCAN_ACCOUNTS from bridge.");
    const accounts = await scanGoogleAccounts();
    const tabs = await discoverTabs();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ 
        type: "tabs_list", 
        data: { 
          tabs,
          accounts
        } 
      }));
    }
    return;
  }

  if (type === "CANCEL_GENERATION") {
    const jobId = data?.jobId;
    const reason = data?.reason || 'user';
    if (jobId) {
      // Single job: touch ONLY that job's tab. Other tabs keep generating.
      rememberCancelled(jobId);
      const queuedOn = removeQueuedJob(jobId);
      if (queuedOn) {
        console.log(`[MythicFrame BEI Worker] Removed cancelled job ${jobId} from tab ${queuedOn} queue (${reason})`);
        emitAuditLog('JOB_DEQUEUED', `Removed job ${jobId} from tab ${queuedOn} queue (${reason})`, { jobId, tabId: queuedOn });
      }
      const job = activeJobs.get(jobId);
      if (job) {
        stopGenerationOnTab(job.tabId, jobId);
        finishJob(jobId, reason === 'timeout' ? 'failed' : 'user_cancelled', reason === 'timeout' ? 'timed out (stuck)' : '');
      }
    } else {
      // Cancel all: clear every tab queue and stop every BEI tab.
      for (const q of tabQueues.values()) for (const j of q) rememberCancelled(j.jobId);
      tabQueues.clear();
      for (const [id, job] of Array.from(activeJobs.entries())) {
        rememberCancelled(id);
        stopGenerationOnTab(job.tabId, id);
        finishJob(id, 'user_cancelled');
      }
      busyTabs.clear();
      chrome.tabs.query({}).then(tabs => {
        for (const tab of tabs) {
          if (tab.id && tab.url && (tab.url.includes("gemini.google.com") || tab.url.includes("chatgpt.com"))) {
            stopGenerationOnTab(tab.id);
          }
        }
      });
    }
    return;
  }

  if (type === "RELOAD_EXTENSION") {
    console.log("[MythicFrame BEI Worker] Reloading extension from disk...");
    if (chrome.runtime && typeof chrome.runtime.reload === 'function') {
      chrome.runtime.reload();
    }
    return;
  }
}

async function fetchUrlAsBase64(url) {
  if (!url || typeof url !== 'string') return '';
  if (url.startsWith('data:image')) return url;

  const upgradedUrl = protocol.upgradeToHighResUrl ? protocol.upgradeToHighResUrl(url) : url;
  const candidates = Array.from(new Set([upgradedUrl, url].filter(Boolean)));

  for (const targetUrl of candidates) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(targetUrl, { headers: { 'Accept': 'image/png,image/jpeg;q=0.9,*/*;q=0.5' } });
        if (res.ok) {
          const mime = res.headers.get('content-type') || 'image/png';
          const buffer = await res.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          let binary = '';
          const len = bytes.byteLength;
          const chunkSize = 8192;
          for (let i = 0; i < len; i += chunkSize) {
            const chunk = bytes.subarray(i, Math.min(i + chunkSize, len));
            binary += String.fromCharCode.apply(null, chunk);
          }
          const dataUrl = `data:${mime};base64,${btoa(binary)}`;
          if (dataUrl && dataUrl.startsWith('data:image') && dataUrl.length > 512) {
            return dataUrl;
          }
        }
      } catch (fetchErr) {
        console.warn(`[MythicFrame BEI Worker] Fetch attempt ${attempt} for ${targetUrl.substring(0, 50)} notice:`, fetchErr);
      }
      await new Promise(r => setTimeout(r, 200 * attempt));
    }
  }
  return url;
}

async function webpDataUrlToPng(dataUrl) {
  try {
    if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return '';
    const blob = await (await fetch(dataUrl)).blob();
    const bmp = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(bmp.width, bmp.height);
    canvas.getContext('2d').drawImage(bmp, 0, 0);
    bmp.close();
    const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
    const bytes = new Uint8Array(await pngBlob.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i += 8192) binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + 8192, bytes.byteLength)));
    return `data:image/png;base64,${btoa(binary)}`;
  } catch (e) {
    console.warn('[MythicFrame BEI Worker] WebP->PNG conversion notice:', e);
    return '';
  }
}

async function fetchExactUrlAsBase64(url) {
  if (!url || typeof url !== 'string') return '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, { credentials: 'include', headers: { 'Accept': 'image/png,image/jpeg;q=0.9,*/*;q=0.5' } });
      if (res.ok) {
        const mime = res.headers.get('content-type') || 'image/jpeg';
        const bytes = new Uint8Array(await res.arrayBuffer());
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i += 8192) binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(i + 8192, bytes.byteLength)));
        const dataUrl = `data:${mime};base64,${btoa(binary)}`;
        if (dataUrl.startsWith('data:image') && dataUrl.length > 512) return dataUrl;
      }
    } catch (e) { console.warn('[MythicFrame BEI Worker] Exact fetch notice:', e); }
    await new Promise(r => setTimeout(r, 250 * attempt));
  }
  return '';
}

// Capture Gemini's native full-size (2K) download when a capture is armed.
if (typeof chrome !== 'undefined' && chrome.downloads && chrome.downloads.onCreated) {
  chrome.downloads.onCreated.addListener(async (item) => {
    // A download carries no tab id: only match it when exactly one capture is waiting,
    // otherwise one job could receive another tab's image.
    if (pendingFullSizeCaptures.size !== 1) return;
    const first = pendingFullSizeCaptures.entries().next().value;
    if (!first) return;
    const [jobId, pending] = first;
    const url = (item && (item.finalUrl || item.url)) || '';
    const isFetchable = /^https?:/i.test(url) && /googleusercontent\.com|gstatic\.com/i.test(url);
    if (!isFetchable) {
      // Blob download (bytes captured in-page by page_hook.js). Record it so a confirmed
      // capture can delete the duplicate file from the user's Downloads.
      if (/Gemini_Generated_Image/i.test(item.filename || '') || /^blob:https?:\/\/gemini\.google\.com/i.test(url)) {
        lastGeminiDownloadId = item.id;
        lastGeminiDownloadAt = Date.now();
      }
      clearTimeout(pending.timer);
      pendingFullSizeCaptures.delete(jobId);
      pending.resolve({ success: false, dataUrl: '' });
      return;
    }
    try { if (chrome.downloads.cancel) await chrome.downloads.cancel(item.id); } catch (e) {}
    try { if (chrome.downloads.erase) chrome.downloads.erase({ id: item.id }); } catch (e) {}
    const dataUrl = await fetchExactUrlAsBase64(url);
    if (!pendingFullSizeCaptures.has(jobId)) return;
    clearTimeout(pending.timer);
    pendingFullSizeCaptures.delete(jobId);
    pending.resolve(dataUrl && dataUrl.startsWith('data:image') ? { success: true, dataUrl } : { success: false, dataUrl: '' });
  });
}

// Track Gemini download filenames (set after creation) and delete approved files once complete.
if (typeof chrome !== 'undefined' && chrome.downloads && chrome.downloads.onChanged) {
  chrome.downloads.onChanged.addListener((delta) => {
    try {
      if (delta.filename && delta.filename.current && /Gemini_Generated_Image/i.test(delta.filename.current) && (Date.now() - lastGeminiDownloadAt < 60000)) {
        lastGeminiDownloadId = delta.id;
        lastGeminiDownloadAt = Date.now();
      }
      if (delta.state && delta.state.current === 'complete' && removeWhenComplete.has(delta.id)) {
        removeWhenComplete.delete(delta.id);
        try { chrome.downloads.removeFile(delta.id, () => void (chrome.runtime && chrome.runtime.lastError)); } catch (e) {}
        try { chrome.downloads.erase({ id: delta.id }); } catch (e) {}
      }
    } catch (e) {}
  });
}

// Listen for messages from content scripts and extension popup
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "ARM_FULLSIZE_CAPTURE") {
    const jobId = message.data?.jobId || 'unknown';
    if (typeof chrome === 'undefined' || !chrome.downloads) {
      sendResponse({ success: false, dataUrl: '' });
      return true;
    }
    const existing = pendingFullSizeCaptures.get(jobId);
    if (existing) { clearTimeout(existing.timer); try { existing.resolve({ success: false, dataUrl: '' }); } catch (e) {} pendingFullSizeCaptures.delete(jobId); }
    const timer = setTimeout(() => {
      const p = pendingFullSizeCaptures.get(jobId);
      if (p) { pendingFullSizeCaptures.delete(jobId); p.resolve({ success: false, dataUrl: '' }); }
    }, 48000);
    pendingFullSizeCaptures.set(jobId, { resolve: sendResponse, timer });
    return true;
  }

  if (message.type === "DISARM_FULLSIZE_CAPTURE") {
    const jobId = message.data?.jobId;
    const p = jobId && pendingFullSizeCaptures.get(jobId);
    if (p) { clearTimeout(p.timer); pendingFullSizeCaptures.delete(jobId); try { p.resolve({ success: false, dataUrl: '' }); } catch (e) {} }
    return;
  }

  if (message.type === "REMOVE_FULLSIZE_DOWNLOAD") {
    const id = lastGeminiDownloadId;
    const fresh = id != null && (Date.now() - lastGeminiDownloadAt < 60000);
    lastGeminiDownloadId = null;
    if (fresh && typeof chrome !== 'undefined' && chrome.downloads && chrome.downloads.search) {
      chrome.downloads.search({ id }, (results) => {
        const d = results && results[0];
        if (d && d.state === 'complete') {
          try { chrome.downloads.removeFile(id, () => void (chrome.runtime && chrome.runtime.lastError)); } catch (e) {}
          try { chrome.downloads.erase({ id }); } catch (e) {}
        } else {
          removeWhenComplete.add(id);
        }
      });
    }
    return;
  }

  if (message.type === "GENERATION_PROGRESS") {
    const pj = message.data && activeJobs.get(message.data.jobId);
    if (pj && message.data.step && pj.lastStep !== message.data.step) {
      pj.lastStep = message.data.step;
      pj.lastStepAt = Date.now();
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
    return;
  }

  if (message.type === "CONVERT_URL_TO_BASE64") {
    const url = message.data?.url || message.url;
    fetchUrlAsBase64(url).then(dataUrl => {
      sendResponse({ success: Boolean(dataUrl && dataUrl.startsWith('data:image')), dataUrl: dataUrl || url });
    }).catch(err => {
      sendResponse({ success: false, dataUrl: url, error: err?.message || String(err) });
    });
    return true;
  }

  if (message.type === "NAV_TRACE") {
    const d = message.data || {};
    const tabId = sender && sender.tab ? sender.tab.id : null;
    const job = d.jobId ? activeJobs.get(d.jobId) : Array.from(activeJobs.values()).find(j => j.tabId === tabId);
    if (job || d.jobId) {
      const c = d.lastClick;
      const click = c ? ` | last click ${c.trusted ? 'USER' : 'SCRIPT'} ${c.tag || ''} "${c.label || ''}" ${c.href || ''}` : ' | no click in last 5s';
      emitAuditLog('NAV_TRACE', `Tab ${tabId} ${d.kind}: ${d.from} -> ${d.to} (job ${d.jobId || (job && job.jobId) || '?'}, submitted: ${Boolean(job && job.submitted)})${click} | stack: ${String(d.stack || '').slice(0, 400)}`, { tabId, jobId: d.jobId || (job && job.jobId) });
    }
    sendResponse({ ack: true });
    return true;
  }

  if (message.type === "CHAT_SESSION_RESET") {
    const { jobId, reason } = message.data || {};
    const job = activeJobs.get(jobId);
    if (job) {
      job.chatMode = 'new_chat';
      job.chatReason = reason;
      const st = job.tabId ? tabChatState.get(job.tabId) : null;
      if (st) { st.turns = 1; st.chatId = null; st.badStreak = 0; st.regenCount = 0; persistTabChatState(); }
      emitAuditLog('CHAT_RESET', `Job ${jobId}: started a new chat on tab ${job.tabId} (${reason})`, { jobId, tabId: job.tabId, target: job.target, accountSlot: job.accountSlot });
    }
    sendResponse({ ack: true });
    return true;
  }

  if (message.type === "PROMPT_SUBMITTED") {
    const { jobId, chatUrl } = message.data || {};
    if (activeJobs.has(jobId)) {
      const job = activeJobs.get(jobId);
      job.submitted = true;
      if (chatUrl) job.chatUrl = chatUrl;
      persistSessionJobs();
      const st = job.tabId ? tabChatState.get(job.tabId) : null;
      const conv = extractConversationId(chatUrl);
      if (st && conv) { st.chatId = conv; persistTabChatState(); }
      console.log(`[MythicFrame BEI] Job ${jobId} marked as submitted (chatUrl: ${chatUrl}).`);
    }
    sendResponse({ ack: true });
    return true;
  }

  if (message.type === "GENERATION_COMPLETED") {
    let { jobId, image, target, metadata } = message.data;
    // Ends the job, records a good result for this tab's chat, and starts the tab's next job.
    const job = finishJob(jobId, 'success');
    if (job && job.target) {
      clearSlotFailures(job.target, job.accountSlot ?? 0);
      clearLimitOnSuccess(job.target, job.accountSlot ?? 0);
    }
    if (!job) {
      // Second delivery for a job that already completed (or was cancelled): never forward it.
      console.log(`[MythicFrame BEI] Ignoring duplicate GENERATION_COMPLETED for ${jobId} (${metadata?.retrievalMethod || 'unknown'}).`);
      sendResponse({ ack: true, ignored: true });
      return true;
    }
    {
      const sizeKB = typeof image === 'string' ? Math.round(image.length / 1024) : 0;
      const method = metadata?.retrievalMethod || 'unknown';
      const isUrl = typeof image === 'string' && !image.startsWith('data:');
      const small = !isUrl && sizeKB > 0 && sizeKB < 300;
      emitAuditLog(small ? 'IMAGE_CAPTURED_SMALL' : 'IMAGE_CAPTURED',
        `Job ${jobId} image captured on tab ${job.tabId}: ${method}, ${isUrl ? 'url' : sizeKB + ' KB'}${metadata?.width ? `, ${metadata.width}x${metadata.height}` : ''}${small ? ' (small: likely a preview, not the full-size master)' : ''}`,
        { jobId, tabId: job.tabId, target: job.target, accountSlot: job.accountSlot, email: maskEmail(tabEmailsCache.get(job.tabId)) });
    }
    if (job && metadata) {
      metadata.tabId = job.tabId;
      metadata.chatSessionMode = job.chatMode;
      metadata.chatDecision = job.chatReason;
      metadata.projectId = job.projectId;
    }
    if (job && job.tabId && metadata && (metadata.chatUrl || metadata.conversationUrl)) {
      const st = tabChatState.get(job.tabId);
      const conv = extractConversationId(metadata.chatUrl || metadata.conversationUrl);
      if (st && conv) { st.chatId = conv; persistTabChatState(); }
    }

    (async () => {
      let finalImage = image;
      let retrievalMethod = metadata?.retrievalMethod || 'in_page';

      // High-Res URL fetch: Ensure background worker converts remote URL to Base64 using extension privileges
      if (typeof finalImage === 'string' && (finalImage.startsWith('http://') || finalImage.startsWith('https://'))) {
        console.log(`[MythicFrame BEI] Background worker converting remote image URL: ${finalImage.substring(0, 80)}...`);
        const b64 = await fetchUrlAsBase64(finalImage);
        if (b64 && b64.startsWith('data:image') && b64.length > 512) {
          finalImage = b64;
          retrievalMethod = 'service_worker_fetch';
          console.log(`[MythicFrame BEI] Service worker successfully converted image to Base64 (${Math.round(finalImage.length / 1024)} KB)`);
        } else {
          retrievalMethod = 'raw_url_fallback';
        }
      } else if (typeof finalImage === 'string' && /^data:(image|video)\//.test(finalImage)) {
        retrievalMethod = metadata?.retrievalMethod || 'in_page_data_uri';
      }

      // Never deliver WebP: re-encode to lossless PNG so saved files are .png.
      // Animated WebP (gif/animate modes) stays as is: PNG re-encode would keep only the first frame.
      const animatedJob = job && (job.mode === 'gif' || job.mode === 'animate');
      if (!animatedJob && typeof finalImage === 'string' && finalImage.startsWith('data:image/webp')) {
        const png = await webpDataUrlToPng(finalImage);
        if (png) {
          finalImage = png;
          if (metadata) metadata.convertedFromWebp = true;
        }
      }

      // Upgrade any candidate or source URLs in metadata
      if (metadata) {
        metadata.retrievalMethod = retrievalMethod;
        metadata.imageFormat = (typeof finalImage === 'string' && finalImage.startsWith('data:')) ? 'base64' : 'url';
        metadata.imageSize = typeof finalImage === 'string' ? finalImage.length : 0;
        if (metadata.srcUrl && protocol.upgradeToHighResUrl) {
          metadata.srcUrl = protocol.upgradeToHighResUrl(metadata.srcUrl);
        }
        if (Array.isArray(metadata.candidates) && protocol.upgradeToHighResUrl) {
          metadata.candidates = metadata.candidates.map(u => protocol.upgradeToHighResUrl(u));
        }
      }

      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: "GENERATION_COMPLETED",
          data: {
            jobId,
            image: finalImage,
            target,
            metadata: jobKeyColors.get(jobId)?.hex ? { ...(metadata || {}), keyColor: jobKeyColors.get(jobId) } : metadata
          }
        }));
      }
    })();

    sendResponse({ ack: true });
    return true;
  }

  if (message.type === "TEXT_COMPLETED") {
    const { jobId, text, target } = message.data || {};
    finishJob(jobId, 'text');
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "TEXT_COMPLETED",
        data: {
          jobId,
          text,
          target
        }
      }));
    }
    sendResponse({ ack: true });
    return true;
  }

  if (message.type === "TEXT_FAILED") {
    const { jobId, error } = message.data || {};
    finishJob(jobId, 'text');
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "TEXT_FAILED",
        data: {
          jobId,
          error
        }
      }));
    }
    sendResponse({ ack: true });
    return true;
  }

  if (message.type === "GENERATION_FAILED") {
    const { jobId, isRateLimited, limitKind, limitText } = message.data;
    let error = message.data.error;
    // Lightweight one-shot DOM snapshot on failure so selector bugs can be fixed from logs/dom without guessing.
    if (sender && sender.tab && sender.tab.id && (sender.tab.url || '').includes('gemini.google.com')) {
      const failTabId = sender.tab.id;
      const failReason = isRateLimited ? 'rate_limit' : (message.data.reason || 'failed');
      try {
        chrome.tabs.sendMessage(failTabId, { action: 'CAPTURE_DOM_SNAPSHOT', data: { reason: failReason } }, (r) => {
          if (chrome.runtime.lastError || !r || !r.snapshot) return;
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'DOM_SNAPSHOT', data: { jobId, reason: failReason, snapshot: r.snapshot } }));
          }
        });
      } catch (e) {}
    }
    if (message.data.signedOut && activeJobs.has(jobId)) {
      const job = finishJob(jobId, 'failed', error);
      const slot = job.accountSlot ?? 0;
      applySlotAuth(slot, 'signed_out');
      moveQueueOffSignedOutSlot(slot);
      moveJobOffSignedOutSlot(buildRerouteJob(job, jobId, slot), slot);
      sendResponse({ ack: true });
      return true;
    }
    const rateLimited = Boolean(isRateLimited || /quota|limit reached|limit resets|rate limit/i.test(error || ''));
    const job = finishJob(jobId, rateLimited ? 'rate_limited' : 'failed', error);

    if (rateLimited && job && job.target) {
      const slot = job.accountSlot ?? 0;
      const limit = markSlotExhausted(job.target, slot, { kind: limitKind, text: limitText || error });
      if (limit) {
        const clock = new Date(limit.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        error = `${error} [slot ${slot} skipped until ${clock}, in ${formatDuration(limit.until - Date.now())}${limit.parsed ? '' : ', estimated'}]`;
      }
      rerouteQueuedJobsOffSlot(job.target, slot);
      // Retry this job once on another account instead of failing it.
      if (job.target === 'gemini' && !job.limitRerouted) {
        const choice = chooseGeminiAccount(slot, job.dispatchMode);
        if (choice && choice.slot !== slot && rerouteAllowed(job, choice.slot)) {
          const retry = buildRerouteJob(job, jobId, choice.slot);
          emitAuditLog('JOB_REROUTED_LIMIT', `Job ${jobId}: slot ${slot} hit its limit; retrying on slot ${choice.slot} (${choice.reason})`, {
            jobId, target: job.target, accountSlot: choice.slot, email: maskEmail(knownGoogleAccounts.get(choice.slot)?.email)
          });
          sendToBridge({ type: "GENERATION_PROGRESS", data: { jobId, step: 'rerouted', detail: `Account on slot ${slot} hit its image limit. Retrying on slot ${choice.slot}...`, timestamp: Date.now() } });
          routeJobToTab(retry).catch(err => {
            sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: `${error} (retry on another account failed: ${err.message || err})` } });
          });
          sendResponse({ ack: true });
          return true;
        }
        if (!choice) {
          const msg = `${error} ${allLimitedMessage('gemini')}`;
          sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: msg } });
          sendResponse({ ack: true });
          return true;
        }
      }
    }

    // Stuck / lost after reload / text-only: retry once on another account instead of failing,
    // and tell the caller when this account keeps failing so it stops sending work there.
    let finalError = error;
    if (!rateLimited && job && job.target === 'gemini' && UNHEALTHY_FAILURE_RE.test(error || '')) {
      const slot = job.accountSlot ?? 0;
      const fails = recordSlotFailure('gemini', slot);
      // Never reroute a slow/stuck generation: the first tab may still finish, so a reroute
      // only made the same image again in another tab.
      const maybeStillRunning = /stuck with no output|timed? ?out/i.test(error || '');
      if (!job.limitRerouted && !maybeStillRunning) {
        const choice = chooseGeminiAccount(slot, job.dispatchMode, slot);
        if (choice && rerouteAllowed(job, choice.slot)) {
          emitAuditLog('JOB_REROUTED_FAILURE', `Job ${jobId}: slot ${slot} failed (${String(error).slice(0, 80)}); retrying on slot ${choice.slot} (${choice.reason})`, {
            jobId, target: job.target, accountSlot: choice.slot, email: maskEmail(knownGoogleAccounts.get(choice.slot)?.email)
          });
          sendToBridge({ type: "GENERATION_PROGRESS", data: { jobId, step: 'rerouted', detail: `Account on slot ${slot} failed. Retrying on slot ${choice.slot}...`, timestamp: Date.now() } });
          routeJobToTab(buildRerouteJob(job, jobId, choice.slot)).catch(err => {
            sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: `${error} (retry on another account failed: ${err.message || err})` } });
          });
          sendResponse({ ack: true });
          return true;
        }
      }
      if (fails >= UNHEALTHY_THRESHOLD) {
        finalError = `${error} [Account on slot ${slot} (${maskEmail(knownGoogleAccounts.get(slot)?.email)}) failed ${fails}x in the last 30m; new requests will skip it. Do not resend to this account.]`;
      }
    }

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "GENERATION_FAILED",
        data: { jobId, error: finalError }
      }));
    }
    sendResponse({ ack: true });
    return true;
  }

  if (message.type === "TAB_AUTH_STATE") {
    const { accountSlot, authState, loadedAt } = message.data || {};
    if (authState === 'signed_out' && sender?.tab?.id) tabEmailsCache.delete(sender.tab.id);
    if (typeof accountSlot === 'number') applySlotAuth(accountSlot, authState, loadedAt);
    sendResponse({ ack: true });
    return true;
  }

  if (message.type === "TAB_INFO_PROACTIVE" || message.type === "TAB_EMAIL_DETECTED") {
    const { target, email, accountSlot, tier, capabilities } = message.data || {};
    if (sender?.tab?.id && email && !isSystemEmail(email)) {
      tabEmailsCache.set(sender.tab.id, email);
      if (target === "gemini") {
        const slot = accountSlot !== undefined ? accountSlot : 0;
        upsertAccount(slot, capabilities ? { slot, email, name: email, tier, capabilities } : { slot, email, name: email, tier });
        console.log(`[MythicFrame BEI] Registered active email for slot ${slot}: ${email}`);
        if (ws && ws.readyState === WebSocket.OPEN) {
          discoverTabs().then(tabs => {
            ws.send(JSON.stringify({
              type: "tab_status_update",
              data: {
                tabs,
                accounts: Array.from(knownGoogleAccounts.values())
              }
            }));
          });
        }
      }
    }
    sendResponse({ ack: true });
    return true;
  }

  if (message.type === "GENERATION_CANCELLED") {
    const { jobId, reason } = message.data || {};
    // In-page "stuck with no output" cancels count as a bad result for this chat.
    finishJob(jobId, /stuck|no output|timed? ?out/i.test(reason || '') ? 'failed' : 'user_cancelled', reason || '');

    console.log(`[MythicFrame BEI Worker] Job ${jobId} cancelled: ${reason}`);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "GENERATION_CANCELLED",
        data: {
          jobId,
          reason: reason || "Generation cancelled manually by user"
        }
      }));
    }
    sendResponse({ ack: true });
    return true;
  }

  if (message.type === "QUERY_TABS_STATUS") {
    discoverTabs().then(tabs => {
      sendResponse({ 
        tabs,
        accounts: Array.from(knownGoogleAccounts.values())
      });
    });
    return true;
  }

  if (message.type === "GET_WORKER_STATUS") {
    discoverTabs().then(tabs => {
      sendResponse({
        wsConnected: Boolean(ws && ws.readyState === WebSocket.OPEN),
        activeJobsCount: activeJobs.size,
        projectDir: currentProjectDir,
        tabs,
        accounts: Array.from(knownGoogleAccounts.values())
      });
    });
    return true;
  }

  if (message.type === "RECONNECT_BRIDGE") {
    connectBridge();
    sendResponse({ status: "reconnecting" });
    return true;
  }

  if (message.type === "GET_CLEAN_CUTOUT_MODE") {
    sendResponse({ enabled: cleanCutoutMode });
    return true;
  }

  if (message.type === "SET_CLEAN_CUTOUT_MODE") {
    cleanCutoutMode = Boolean(message.enabled);
    if (chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ cleanCutoutMode });
    }
    sendResponse({ success: true, enabled: cleanCutoutMode });
    return true;
  }

  if (message.type === "GET_NO_AI_SLOP_MODE") {
    sendResponse({ enabled: noAiSlopMode });
    return true;
  }

  if (message.type === "SET_NO_AI_SLOP_MODE") {
    noAiSlopMode = Boolean(message.enabled);
    if (chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ noAiSlopMode });
    }
    sendResponse({ success: true, enabled: noAiSlopMode });
    return true;
  }

  if (message.type === "SET_PROJECT_DIR") {
    const newDir = message.projectDir || DEFAULT_PROJECT_DIR;
    currentProjectDir = newDir;
    projectDirManual = Boolean(message.projectDir);
    if (chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ mythicProjectDir: newDir, mythicProjectDirManual: projectDirManual });
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "update_project_dir",
        data: { projectDir: newDir }
      }));
    }
    sendResponse({ success: true, projectDir: newDir });
    return true;
  }

  if (message.type === "GET_PROJECT_DIR") {
    sendResponse({ projectDir: currentProjectDir });
    return true;
  }

  if (message.type === "GET_PERFORMANCE_METRICS") {
    getPerformanceMetrics().then(metrics => {
      sendResponse(metrics);
    }).catch(err => {
      sendResponse({ error: err?.message || String(err) });
    });
    return true;
  }

  if (message.type === "DISCARD_BEI_TABS") {
    discardBEITabs().then(result => {
      sendResponse(result);
    }).catch(err => {
      sendResponse({ error: err?.message || String(err), discardedCount: 0 });
    });
    return true;
  }
});

/**
 * Collects runtime memory and performance metrics for the BEI Extension
 */
async function getPerformanceMetrics() {
  const metrics = {
    workerHeapMB: null,
    systemMemory: null,
    systemCpu: null,
    tabsCount: {
      geminiTotal: 0,
      geminiActive: 0,
      geminiDiscarded: 0,
      chatgptTotal: 0,
      chatgptActive: 0,
      chatgptDiscarded: 0
    },
    activeJobsCount: activeJobs.size,
    estimatedTabRamMB: 0,
    estimatedRamSavedMB: 0
  };

  // 1. Worker JS Heap
  if (typeof performance !== 'undefined' && performance.memory) {
    metrics.workerHeapMB = Math.round((performance.memory.usedJSHeapSize / (1024 * 1024)) * 10) / 10;
  }

  // 2. Open BEI Tabs (Gemini & ChatGPT)
  try {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      const url = (t.url || t.pendingUrl || '').toLowerCase();
      if (url.includes('gemini.google.com')) {
        metrics.tabsCount.geminiTotal++;
        if (t.discarded) metrics.tabsCount.geminiDiscarded++;
        else metrics.tabsCount.geminiActive++;
      } else if (url.includes('chatgpt.com')) {
        metrics.tabsCount.chatgptTotal++;
        if (t.discarded) metrics.tabsCount.chatgptDiscarded++;
        else metrics.tabsCount.chatgptActive++;
      }
    }
  } catch (e) {}

  // Estimated RAM: typical live Gemini/ChatGPT web app uses ~400MB
  metrics.estimatedTabRamMB = (metrics.tabsCount.geminiActive + metrics.tabsCount.chatgptActive) * 400;
  metrics.estimatedRamSavedMB = (metrics.tabsCount.geminiDiscarded + metrics.tabsCount.chatgptDiscarded) * 400;

  // 3. System RAM info
  if (chrome.system && chrome.system.memory) {
    try {
      const memInfo = await new Promise(r => chrome.system.memory.getInfo(r));
      if (memInfo) {
        metrics.systemMemory = {
          totalGB: Math.round((memInfo.capacity / (1024 * 1024 * 1024)) * 10) / 10,
          availableGB: Math.round((memInfo.availableCapacity / (1024 * 1024 * 1024)) * 10) / 10,
          usedPercent: Math.round(((memInfo.capacity - memInfo.availableCapacity) / memInfo.capacity) * 100)
        };
      }
    } catch (e) {}
  }

  // 4. System CPU info
  if (chrome.system && chrome.system.cpu) {
    try {
      const cpuInfo = await new Promise(r => chrome.system.cpu.getInfo(r));
      if (cpuInfo) {
        metrics.systemCpu = {
          modelName: cpuInfo.modelName,
          numOfProcessors: cpuInfo.numOfProcessors
        };
      }
    } catch (e) {}
  }

  return metrics;
}

/**
 * Hibernates (discards from RAM) inactive background Gemini and ChatGPT tabs
 * Keeps tab alive in tab bar/groups but frees hundreds of megabytes of RAM.
 */
async function discardBEITabs() {
  const busyTabIds = new Set();
  for (const job of activeJobs.values()) {
    if (job.tabId) busyTabIds.add(job.tabId);
  }

  let discardedCount = 0;
  try {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      if (!t.id || busyTabIds.has(t.id) || getTabLoad(t.id) > 0 || t.active || t.discarded) continue;
      const url = (t.url || t.pendingUrl || '').toLowerCase();
      if (url.includes('gemini.google.com') || url.includes('chatgpt.com')) {
        try {
          await chrome.tabs.discard(t.id);
          discardedCount++;
        } catch (e) {
          console.warn(`[MythicFrame BEI] Could not discard tab ${t.id}:`, e);
        }
      }
    }
  } catch (e) {}
  return { discardedCount, freedRamMBEstimate: discardedCount * 400 };
}

// Update tabs list when tabs are updated/removed & handle reload recovery
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  // Session URL Tracking: If tab URL transitions to /app/<chat_id>, store for recovery
  for (const [jobId, job] of activeJobs.entries()) {
    if (job.tabId === tabId && tab.url && tab.url.includes("gemini.google.com/u/")) {
      // Only after the prompt is sent: before that the tab may still show an older chat.
      if (tab.url.includes("/app/") && job.submitted) {
        job.chatUrl = tab.url;
        persistSessionJobs();
      }
    }
  }

  if (changeInfo.status === "complete" && tab.url && (tab.url.includes("gemini.google.com") || tab.url.includes("chatgpt.com"))) {
    tabEmailsCache.delete(tabId);
    const target = tab.url.includes("gemini.google.com") ? "gemini" : "chatgpt";
    await ensureContentScriptInjected(tabId, target);

    // Reload Recovery: only for a REAL reload. Gemini also fires "complete" when it changes the URL
    // to /app/<chat id> after submission; the page's own watcher is still running then, and starting
    // a second one returned half-rendered previews (and re-sent prompts -> duplicates).
    for (const [jobId, job] of Array.from(activeJobs.entries())) {
      if (job.tabId === tabId) {
        if (job.isText || job.dispatching || (Date.now() - (job.lastDispatchAt || 0) < 4000)) continue; // dispatchPromptToTab handles its own reloads
        const status = await askTabJobStatus(tabId, jobId);
        if (status && status.running) {
          console.log(`[MythicFrame BEI] Tab ${tabId} URL changed but job ${jobId} is still running in the page. No recovery needed.`);
          continue;
        }
        if (!activeJobs.has(jobId)) continue; // finished while we were asking
        console.log(`[MythicFrame BEI] Tab ${tabId} reloaded with active job ${jobId} (submitted: ${job.submitted}). Initiating recovery...`);
        emitAuditLog('JOB_RECOVERY', `Tab ${tabId} reloaded during job ${jobId} (submitted: ${Boolean(job.submitted)}); recovering`, { jobId, tabId, target: job.target, accountSlot: job.accountSlot });
        if (job.submitted) {
          // Submitted case: Run DOM recovery scan without duplicate prompt
          chrome.tabs.sendMessage(tabId, {
            action: "RECOVER_JOB",
            data: {
              jobId,
              prompt: job.prompt,
              chatUrl: job.chatUrl,
              quality: job.quality,
              aspectRatio: job.aspectRatio,
              modelQuality: job.modelQuality,
              images: job.images || []
            }
          });
        } else {
          // Draft Loss case: Re-dispatch prompt to composer
          console.log(`[MythicFrame BEI] Tab ${tabId} reloaded before submission. Re-dispatching prompt for job ${jobId}...`);
          job.dispatching = true;
          job.lastDispatchAt = Date.now();
          try {
            await dispatchPromptToTab(
              tabId,
              jobId,
              job.target,
              job.prompt,
              job.timeoutSeconds,
              job.accountSlot,
              job.images,
              job.tabMode,
              job.bringTabToFront,
              job.aspectRatio,
              job.quality,
              job.modelQuality,
              // Keep the mode decided at dispatch (decideChatMode may have forced new_chat).
              job.chatMode || job.chatSessionMode || 'same_chat',
              job.mode || 'image'
            );
          } finally {
            job.dispatching = false;
            job.lastDispatchAt = Date.now();
          }
        }
      }
    }

    const tabs = await discoverTabs();
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ 
        type: "tabs_list", 
        data: { 
          tabs,
          accounts: Array.from(knownGoogleAccounts.values())
        } 
      }));
    }
  }
});

chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  const move = (map) => { if (map.has(removedTabId)) { map.set(addedTabId, map.get(removedTabId)); map.delete(removedTabId); } };
  move(tabQueues); move(tabChatState); move(tabEmailsCache); move(tabChatHistory);
  if (busyTabs.delete(removedTabId)) busyTabs.add(addedTabId);
  if (tabStarting.delete(removedTabId)) tabStarting.add(addedTabId);
  keepVisibleTabs.delete(removedTabId); // the debugger session does not survive a replace
  clearTabIdle(removedTabId);
  let moved = 0;
  for (const job of activeJobs.values()) if (job.tabId === removedTabId) { job.tabId = addedTabId; moved++; }
  persistSessionJobs();
  persistTabChatState();
  emitAuditLog('TAB_REPLACED', `Tab ${removedTabId} was replaced by ${addedTabId} (browser sleep/wake); moved its queue and ${moved} running job(s)`, { tabId: addedTabId });
  if (getTabLoad(addedTabId) > 0) {
    if (isTabWorking(addedTabId)) markTabBusy(addedTabId); else processTabQueue(addedTabId);
  }
});

// Jobs not yet sent to Gemini survive a browser restart: saved here when their window closes, and
// re-queued after reconnect if the server is still waiting for them (see reconcileWithServer).
const REQUEUE_KEY = 'mythicRequeueJobs';
async function saveForRequeue(jobs) {
  if (!jobs.length) return;
  try {
    const cur = (await chrome.storage.local.get(REQUEUE_KEY))[REQUEUE_KEY] || [];
    const byId = new Map(cur.map(j => [j.jobId, j]));
    for (const j of jobs) byId.set(j.jobId, { ...j, savedAt: Date.now() });
    await chrome.storage.local.set({ [REQUEUE_KEY]: Array.from(byId.values()).slice(-30) });
  } catch (e) {}
}
let requeueChecked = false;
async function requeueSavedJobs(pending) {
  if (requeueChecked) return;
  requeueChecked = true;
  let saved = [];
  try { saved = (await chrome.storage.local.get(REQUEUE_KEY))[REQUEUE_KEY] || []; await chrome.storage.local.remove(REQUEUE_KEY); } catch (e) { return; }
  for (const j of saved) {
    if (!pending.has(j.jobId) || activeJobs.has(j.jobId) || Date.now() - (j.savedAt || 0) > 20 * 60 * 1000) continue;
    emitAuditLog('JOB_REQUEUED', `Re-queued job ${j.jobId} after the browser/tab closed before it was sent`, { jobId: j.jobId, target: j.target, accountSlot: j.accountSlot });
    routeJobToTab({ ...j, receivedAt: Date.now(), deadline: Date.now() + 30 * 60 * 1000 }).catch(err => {
      sendToBridge({ type: "GENERATION_FAILED", data: { jobId: j.jobId, error: `Browser tab was closed; re-queue failed: ${err.message || err}` } });
    });
  }
}

chrome.tabs.onRemoved.addListener(async (tabId, removeInfo = {}) => {
  releaseTab(tabId);
  keepVisibleTabs.delete(tabId);
  clearTabIdle(tabId);
  const cachedEmail = tabEmailsCache.get(tabId);
  tabEmailsCache.delete(tabId);
  tabChatState.delete(tabId);
  persistTabChatState();
  let activeJobFound = false;

  // Jobs still waiting on the closed tab move to another tab of the same account.
  const orphaned = tabQueues.get(tabId) || [];
  tabQueues.delete(tabId);
  // Window/browser closing (e.g. Chrome restart): keep unsent jobs for after the restart instead of failing them.
  const closingWindow = Boolean(removeInfo.isWindowClosing);
  const unsentActive = Array.from(activeJobs.values()).filter(j => j.tabId === tabId && !j.submitted && !j.isText);
  if (closingWindow) await saveForRequeue([...orphaned, ...unsentActive].map(j => { const { tabId: _t, ...rest } = j; return rest; }));
  for (const job of (closingWindow ? [] : orphaned)) {
    routeJobToTab(job).catch(err => {
      sendToBridge({ type: "GENERATION_FAILED", data: { jobId: job.jobId, error: `Tab closed and re-routing failed: ${err.message || err}` } });
    });
  }

  for (const [jobId, job] of activeJobs.entries()) {
    if (job.tabId === tabId) {
      activeJobFound = true;
      // Not sent to Gemini yet: move it (or keep it for after the restart) instead of failing.
      if (!job.submitted && !job.isText) {
        activeJobs.delete(jobId);
        persistSessionJobs();
        if (!closingWindow) {
          const { tabId: _t, ...rest } = job;
          routeJobToTab({ ...rest, receivedAt: Date.now() }).catch(err => {
            sendToBridge({ type: "GENERATION_FAILED", data: { jobId, error: `Browser tab was closed before sending; re-routing failed: ${err.message || err}` } });
          });
        }
        emitAuditLog("TAB_CLOSED", `Tab ${tabId} closed before job ${jobId} was sent; ${closingWindow ? "kept for after restart" : "moved to another tab"}`, { tabId, jobId });
        continue;
      }
      const target = job.target;
      const slot = job.accountSlot;
      activeJobs.delete(jobId);
      persistSessionJobs();
      emitAuditLog("TAB_CLOSED", `Tab ${tabId} was closed while executing job ${jobId}`, {
        tabId,
        target,
        accountSlot: slot,
        email: maskEmail(cachedEmail),
        jobId,
        reason: "closed_during_generation"
      });
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: "GENERATION_FAILED",
          data: { jobId, error: "Browser tab was closed during generation (the prompt was already sent, so it is not re-sent to avoid a duplicate)" }
        }));
      }
    }
  }

  if (!activeJobFound) {
    emitAuditLog("TAB_CLOSED", `Tab ${tabId} was closed`, {
      tabId,
      email: maskEmail(cachedEmail),
      reason: "user_or_browser_closed"
    });
  }
});

// Start initial connection and tab injection
connectBridge();
