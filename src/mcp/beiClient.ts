import fs from 'fs';
import path from 'path';
import os from 'os';
import { spawn } from 'child_process';
import http from 'http';

export interface BEITabInfo {
  tabId: number;
  url: string;
  target: 'gemini' | 'chatgpt' | 'other';
  accountSlot?: number;
  email?: string;
  title?: string;
  status?: string;
  active?: boolean;
}

export interface BEIAccountInfo {
  slot: number;
  email: string;
  name?: string;
  tier?: 'free' | 'pro';
}

export interface MythicEngineStatus {
  /** Internet state reported by the extension (online:false = ask the user to fix their connection). */
  network?: { online: boolean; since?: number; message?: string };
  /** Failure patterns repeated in the last 24h; propose a fix to the user. */
  recurringIssues?: string[];
  serverRunning: boolean;
  serverUrl: string;
  bridgeRunning: boolean;
  bridgePort: number;
  beiConnected: boolean;
  tabs: BEITabInfo[];
  accounts: BEIAccountInfo[];
  activeJobsCount: number;
  hasGeminiApiKey: boolean;
  availableEngines: ('bei' | 'gemini-api' | 'prompt-only')[];
  summary: string;
}

export interface BEIGenerateOptions {
  prompt: string;
  aspectRatio?: string;
  target?: 'gemini' | 'chatgpt';
  accountSlot?: number;
  preferredEmail?: string;
  /** true when preferredEmail / accountSlot came from mythic_project.json defaults: a hint, not a pin (Pro-first still wins). */
  emailIsDefault?: boolean;
  slotIsDefault?: boolean;
  images?: string[];
  timeoutSeconds?: number;
  tabMode?: 'current' | 'new';
  bringTabToFront?: boolean;
  quality?: 'standard' | 'high' | 'ultra_original';
  dispatchMode?: 'single' | 'multi';
  chatSessionMode?: 'same_chat' | 'temporary_chat' | 'new_chat';
  /** Generation mode: 'image' (default) or 'gif'/'animate' (animated output kept as raw bytes). Restyle/design/visualize are prompt presets. */
  mode?: 'image' | 'gif' | 'animate' | 'restyle' | 'design' | 'visualize';
  /** Project the job belongs to. A tab switching to a different project always starts a new chat. */
  projectId?: string;
}

export interface BEIGenerateResult {
  success: boolean;
  filePath: string;
  imageBase64: string;
  jobId: string;
  metadata?: any;
}

export interface BEITextOptions {
  prompt: string;
  images?: string[];
  target?: 'gemini' | 'chatgpt';
  accountSlot?: number;
  timeoutSeconds?: number;
}

export interface BEIEditorActionOptions {
  action: 'isolate_object' | 'brush_edit' | 'split_layers' | 'transparent_cutout' | 'recolor_hex';
  prompt?: string;
  images?: string[];
  coordinates?: { x: number; y: number };
  maskStrokes?: Array<Array<{ x: number; y: number }>>;
  hexColor?: string;
  target?: 'gemini';
  accountSlot?: number;
  timeoutSeconds?: number;
}

export interface BEITextResult {
  success: boolean;
  text: string;
  jobId: string;
}

const BRIDGE_PORT = Number(process.env.BEI_PORT) || 58925;
const WEB_PORT = Number(process.env.PORT) || 3488;

/**
 * Dynamically resolves the root directory of the MythicFrame project.
 * Works on any OS, drive letter, or installation directory.
 */
function resolveProjectRoot(): string {
  if (process.env.MYTHICFRAME_ROOT && fs.existsSync(process.env.MYTHICFRAME_ROOT)) {
    return path.resolve(process.env.MYTHICFRAME_ROOT);
  }

  const isMythicFrameDir = (dir: string): boolean => {
    try {
      const pkgPath = path.join(dir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg.name === 'mythicframe') return true;
      }
    } catch {
      // ignore
    }
    return fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'src'));
  };

  // 1. Check current working directory and walk up
  let currentDir = process.cwd();
  for (let i = 0; i < 5; i++) {
    if (isMythicFrameDir(currentDir)) return currentDir;
    const parent = path.dirname(currentDir);
    if (parent === currentDir) break;
    currentDir = parent;
  }

  // 2. Resolve relative to entry file if executed via node and walk up
  if (process.argv[1]) {
    let scriptDir = path.dirname(path.resolve(process.argv[1]));
    for (let i = 0; i < 5; i++) {
      if (isMythicFrameDir(scriptDir)) return scriptDir;
      const parent = path.dirname(scriptDir);
      if (parent === scriptDir) break;
      scriptDir = parent;
    }
  }

  return process.cwd();
}

const PROJECT_ROOT = resolveProjectRoot();

/**
 * The project the *calling* session works in (its cwd), not the MythicFrame install.
 * MYTHICFRAME_ROOT only says where MythicFrame lives; using its mythic_project.json
 * made every session report "Kingdoms Divided". Walks up from cwd for a
 * mythic_project.json; without one, the project is named after the cwd folder.
 */
export function resolveCallerProject(): { projectName: string; configFile?: string; config?: any } {
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    const file = path.join(dir, 'mythic_project.json');
    if (fs.existsSync(file)) {
      try {
        const config = JSON.parse(fs.readFileSync(file, 'utf8'));
        return { projectName: config?.projectName || path.basename(dir), configFile: file, config };
      } catch {}
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { projectName: path.basename(process.cwd()) || 'Untitled Project' };
}

/**
 * Checks the status of MythicFrame web server and BEI extension bridge.
 */
export async function checkMythicStatus(): Promise<MythicEngineStatus> {
  let bridgeRunning = false;
  let beiConnected = false;
  let tabs: BEITabInfo[] = [];
  let accounts: BEIAccountInfo[] = [];
  let activeJobsCount = 0;
  let network: { online: boolean; since?: number; message?: string } | undefined;
  let recurringIssues: string[] = [];
  let serverRunning = false;

  // 1. Probe BEI Bridge port 58925
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/status`, {
      signal: AbortSignal.timeout(2000)
    });
    if (res.ok) {
      bridgeRunning = true;
      const data: any = await res.json();
      beiConnected = !!data.connected;
      tabs = data.tabs || [];
      accounts = data.accounts || [];
      activeJobsCount = data.activeJobsCount || 0;
      network = data.network;
      recurringIssues = Array.isArray(data.recurringIssues) ? data.recurringIssues : [];
    }
  } catch {
    // Bridge offline
  }

  // 2. Probe Web server port 3488
  try {
    const res = await fetch(`http://localhost:${WEB_PORT}/api/bei/status`, {
      signal: AbortSignal.timeout(2000)
    });
    if (res.ok) {
      serverRunning = true;
    }
  } catch {
    // Server offline
  }

  // 3. Check for Gemini API key in .env or .env.local
  let hasGeminiApiKey = false;
  try {
    const envLocal = path.join(PROJECT_ROOT, '.env.local');
    const envFile = path.join(PROJECT_ROOT, '.env');
    if (fs.existsSync(envLocal)) {
      const txt = fs.readFileSync(envLocal, 'utf8');
      if (/GEMINI_API_KEY=\S+/.test(txt)) hasGeminiApiKey = true;
    }
    if (!hasGeminiApiKey && fs.existsSync(envFile)) {
      const txt = fs.readFileSync(envFile, 'utf8');
      if (/GEMINI_API_KEY=\S+/.test(txt)) hasGeminiApiKey = true;
    }
    if (!hasGeminiApiKey && process.env.GEMINI_API_KEY) {
      hasGeminiApiKey = true;
    }
  } catch {
    // ignore
  }

  const availableEngines: ('bei' | 'gemini-api' | 'prompt-only')[] = ['prompt-only'];
  if (beiConnected && tabs.some(t => t.target === 'gemini' || t.target === 'chatgpt')) {
    availableEngines.unshift('bei');
  }
  if (hasGeminiApiKey) {
    availableEngines.push('gemini-api');
  }

  // Summary message
  const statusParts: string[] = [];
  if (serverRunning || bridgeRunning) {
    statusParts.push(`Server: Running on http://localhost:${WEB_PORT} (Bridge Port ${BRIDGE_PORT})`);
  } else {
    statusParts.push(`Server: OFFLINE (use mythic_launch_server or npm run dev)`);
  }

  if (beiConnected) {
    const activeTab = tabs.find(t => t.target === 'gemini' || t.target === 'chatgpt');
    const accountStr = activeTab?.email ? ` (${activeTab.email})` : '';
    statusParts.push(`BEI Extension: Connected with ${tabs.length} tab(s)${accountStr}`);
  } else {
    statusParts.push(`BEI Extension: Not connected (ensure Chrome extension is installed & Chrome tab open)`);
  }

  if (hasGeminiApiKey) {
    statusParts.push(`Gemini API Key: Configured in environment`);
  } else {
    statusParts.push(`Gemini API Key: Not configured (optional if using BEI)`);
  }

  return {
    network,
    recurringIssues,
    serverRunning: serverRunning || bridgeRunning,
    serverUrl: `http://localhost:${WEB_PORT}`,
    bridgeRunning,
    bridgePort: BRIDGE_PORT,
    beiConnected,
    tabs,
    accounts,
    activeJobsCount,
    hasGeminiApiKey,
    availableEngines,
    summary: statusParts.join(' | ')
  };
}

/**
 * Auto-launches MythicFrame web/bridge server if not already running.
 */
export async function launchMythicServer(): Promise<{ success: boolean; message: string }> {
  const current = await checkMythicStatus();
  if (current.serverRunning) {
    return { success: true, message: `MythicFrame server is already running (${current.summary})` };
  }

  try {
    const isWindows = process.platform === "win32";
    const command = isWindows ? "cmd.exe" : "npm";
    const args = isWindows 
      ? ["/c", "start", "/MIN", "npm.cmd", "run", "dev"]
      : ["run", "dev"];

    const devServer = spawn(command, args, {
      cwd: PROJECT_ROOT,
      detached: true,
      stdio: "ignore",
      windowsHide: false,
      env: { ...process.env, NODE_ENV: "development" }
    });
    devServer.unref();

    // Poll for up to 8 seconds
    const start = Date.now();
    while (Date.now() - start < 8000) {
      await new Promise(r => setTimeout(r, 1000));
      const checked = await checkMythicStatus();
      if (checked.serverRunning) {
        return {
          success: true,
          message: `Successfully launched MythicFrame server on http://localhost:${WEB_PORT} (Bridge Port: ${BRIDGE_PORT})`
        };
      }
    }

    return {
      success: true,
      message: `Launched server start command; please allow a few seconds for initialization on http://localhost:${WEB_PORT}.`
    };
  } catch (err: any) {
    return { success: false, message: `Failed to launch server: ${err.message}` };
  }
}

/**
 * Focuses or opens a Chrome browser tab for Google Gemini or ChatGPT via BEI.
 */
export async function openBEITab(target: 'gemini' | 'chatgpt' = 'gemini', accountSlot: number = 0): Promise<{ success: boolean; message: string }> {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/open-tab`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, accountSlot, bringTabToFront: true })
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, message: `Failed to open tab: ${errText}` };
    }
    const data: any = await res.json();
    return { success: true, message: `Opened/focused ${target} tab in Chrome (Account slot ${accountSlot})` };
  } catch (err: any) {
    return { success: false, message: `Could not reach BEI Bridge: ${err.message}` };
  }
}

/**
 * Triggers background scanning of Google account slots /u/0 through /u/3 via BEI.
 */
export async function scanBEIAccounts(): Promise<{ success: boolean; message: string }> {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/scan-accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, message: `Scan request failed: ${errText}` };
    }
    return { success: true, message: `Account auto-detection initiated in Chrome background.` };
  } catch (err: any) {
    return { success: false, message: `Could not reach BEI Bridge: ${err.message}` };
  }
}

/**
 * Ensures the target AI tab is active in Chrome to prevent background throttling.
 */
export async function setActiveBEITab(target: 'gemini' | 'chatgpt' = 'gemini', accountSlot: number = 0): Promise<{ success: boolean; message: string; tabId?: number }> {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/set-active-tab`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, accountSlot })
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, message: `Failed to set active tab: ${errText}` };
    }
    const data: any = await res.json();
    return { success: true, message: `Active tab set successfully for ${target} slot ${accountSlot}`, tabId: data.tabId };
  } catch (err: any) {
    return { success: false, message: `Could not reach BEI Bridge: ${err.message}` };
  }
}

/**
 * Switches to and activates the Gemini or ChatGPT tab, brings window to foreground,
 * checks generation status, and harvests any completed image from the DOM.
 */
export async function switchAndVerifyBEITab(target: 'gemini' | 'chatgpt' = 'gemini', accountSlot: number = 0, tabId?: number, bringTabToFront = false): Promise<{ success: boolean; message: string; data?: any }> {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/switch-and-verify-tab`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, accountSlot, tabId, bringTabToFront })
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, message: `Failed to verify tab: ${errText}` };
    }
    const data: any = await res.json();
    return { success: true, message: `Tab verified successfully`, data };
  } catch (err: any) {
    return { success: false, message: `Could not reach BEI Bridge: ${err.message}` };
  }
}

/**
 * Fetches assets from Google Gemini Web Library (/library).
 */
export async function fetchBEILibraryAssets(target: 'gemini' = 'gemini', accountSlot: number = 0, limit: number = 5): Promise<{ success: boolean; assets?: any[]; message?: string }> {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/library`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target, accountSlot, limit })
    });
    if (!res.ok) {
      const errText = await res.text();
      return { success: false, message: `Failed to fetch library assets: ${errText}` };
    }
    const data: any = await res.json();
    return { success: true, assets: data.assets || [], message: `Found ${(data.assets || []).length} assets in ${target} Library.` };
  } catch (err: any) {
    return { success: false, message: `Could not reach BEI Bridge: ${err.message}` };
  }
}

/**
 * Downloads a library asset URL into outputs/bei/ and returns the local file path.
 */
export async function saveLibraryAssetToFile(assetUrl: string, prefix = 'library'): Promise<{ filePath: string; sizeMB: string; base64: string } | null> {
  try {
    const outDir = path.join(PROJECT_ROOT, 'outputs', 'bei');
    if (!fs.existsSync(outDir)) {
      fs.mkdirSync(outDir, { recursive: true });
    }

    let buffer: Buffer;
    let extension = 'jpg';

    if (assetUrl.startsWith('data:image/')) {
      const isPng = assetUrl.startsWith('data:image/png');
      const isWebp = assetUrl.startsWith('data:image/webp');
      extension = isPng ? 'png' : (isWebp ? 'webp' : 'jpg');
      const base64Data = assetUrl.replace(/^data:image\/\w+;base64,/, '');
      buffer = Buffer.from(base64Data, 'base64');
    } else {
      const res = await fetch(assetUrl, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) return null;
      const arrBuf = await res.arrayBuffer();
      buffer = Buffer.from(arrBuf);
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('png')) extension = 'png';
      else if (ct.includes('webp')) extension = 'webp';
    }

    if (buffer.length > 12 && buffer.toString('utf8', 0, 4) === 'RIFF' && buffer.toString('utf8', 8, 12) === 'WEBP') {
      extension = 'webp';
    }

    const fileName = `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}.${extension}`;
    const filePath = path.join(outDir, fileName);
    fs.writeFileSync(filePath, buffer);

    const sizeMB = `${(buffer.length / (1024 * 1024)).toFixed(2)} MB`;
    const mimeSubtype = extension === 'png' ? 'png' : (extension === 'webp' ? 'webp' : 'jpeg');
    const base64 = `data:image/${mimeSubtype};base64,${buffer.toString('base64')}`;
    return { filePath, sizeMB, base64 };
  } catch (err) {
    console.warn('[MythicFrame BEI] Failed to save library asset to file:', err);
    return null;
  }
}

/**
 * Fetches all active settings, accounts, quotas, and preferences from MythicFrame.
 */
export async function getMythicSettings(): Promise<any> {
  try {
    const res = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/status`, {
      signal: AbortSignal.timeout(3000)
    });
    const statusData = res.ok ? await res.json() : null;
    return {
      success: true,
      bridgeRunning: Boolean(statusData),
      bridgePort: BRIDGE_PORT,
      webPort: WEB_PORT,
      extensionVersion: statusData?.extensionVersion || '1.5.6',
      connected: Boolean(statusData?.connected),
      accounts: statusData?.accounts || [],
      tabs: statusData?.tabs || [],
      activeJobsCount: statusData?.activeJobsCount || 0
    };
  } catch (err: any) {
    return {
      success: false,
      error: `Could not reach MythicFrame bridge on port ${BRIDGE_PORT}: ${err.message}`
    };
  }
}

function postJson(url: string, body: unknown, timeoutMs: number): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length }
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`no reply from BEI bridge after ${Math.round(timeoutMs / 1000)}s`)));
    req.on('error', reject);
    req.end(data);
  });
}

/** Polls ~/Downloads for a full-size Gemini image saved after `sinceMs`. Returns its path or null. */
async function waitForDownloadedImage(sinceMs: number, waitMs: number): Promise<string | null> {
  const dir = path.join(os.homedir(), 'Downloads');
  const deadline = Date.now() + waitMs;
  while (true) {
    try {
      if (fs.existsSync(dir)) {
        const hits = fs.readdirSync(dir)
          .filter((f) => /Gemini_Generated_Image/i.test(f) && /\.(jpe?g|png)$/i.test(f))
          .map((f) => { const p = path.join(dir, f); const st = fs.statSync(p); return { p, m: st.mtimeMs, size: st.size }; })
          .filter((f) => f.m >= sinceMs && f.size > 200 * 1024)
          .sort((a, b) => b.m - a.m);
        if (hits.length) return hits[0].p;
      }
    } catch {}
    if (Date.now() >= deadline) return null;
    await new Promise((r) => setTimeout(r, 5000));
  }
}

/**
 * Dispatches an image generation request directly to the BEI extension bridge.
 */
export async function generateWithBEI(options: BEIGenerateOptions): Promise<BEIGenerateResult> {
  const {
    prompt,
    aspectRatio = '1:1',
    target = 'gemini',
    accountSlot = 0,
    preferredEmail,
    images = [],
    timeoutSeconds = 480,
    tabMode = 'same_window_group',
    bringTabToFront = false,
    quality = 'ultra_original',
    dispatchMode = 'single',
    chatSessionMode = 'same_chat',
    mode = 'image'
  } = options;
  const animated = mode === 'gif' || mode === 'animate';

  let projectId = options.projectId;
  let proEmails: string[] | undefined;
  try {
    const cfgPath = path.join(resolveProjectRoot(), 'mythic_project.json');
    if (!projectId) projectId = resolveCallerProject().projectName;
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      // Manual Pro override: "proEmails": ["you@gmail.com"] — these accounts are always treated as Pro.
      if (Array.isArray(cfg?.proEmails)) proEmails = cfg.proEmails.filter((e: any) => typeof e === 'string');
    }
  } catch {}

  // Process reference images (convert local file paths to base64 data URIs if necessary)
  const processedImages: string[] = [];
  for (const img of images) {
    if (img.startsWith('data:image/')) {
      processedImages.push(img);
    } else if (fs.existsSync(img)) {
      const ext = path.extname(img).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      const b64 = fs.readFileSync(img).toString('base64');
      processedImages.push(`data:${mime};base64,${b64}`);
    }
  }

  const payload = {
    prompt,
    fullPrompt: prompt,
    aspectRatio,
    target,
    accountSlot,
    // Only a slot the caller chose is pinned; otherwise the extension's Pro-first picker decides.
    slotExplicit: options.accountSlot !== undefined && !options.slotIsDefault,
    preferredEmail,
    preferredEmailIsDefault: options.emailIsDefault === true,
    images: processedImages,
    timeoutSeconds,
    tabMode,
    bringTabToFront,
    quality,
    dispatchMode,
    chatSessionMode,
    mode,
    projectId: projectId || 'default',
    source: 'mcp',
    proEmails
  };

  let result: any = null;
  const dispatchedAt = Date.now();

  try {
    // node:http instead of fetch: fetch (undici) cuts the request at 300 s with "fetch failed",
    // while the bridge legitimately waits up to timeoutSeconds for Gemini.
    const response = await postJson(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/generate`, payload, (timeoutSeconds + 120) * 1000);
    if (response.status < 200 || response.status >= 300) {
      let errorData: any = {};
      try { errorData = JSON.parse(response.body); } catch {}
      throw new Error(errorData.message || errorData.error || `BEI generation failed with status ${response.status}`);
    }
    result = JSON.parse(response.body);
    if (!result.success || !result.image) {
      throw new Error(result.error || 'BEI bridge did not return a valid image.');
    }
  } catch (err: any) {
    console.warn(`[MythicFrame BEI] Generation error: ${err.message}`);
    // Gemini often finishes after the job was reported failed: its full-size image lands in ~/Downloads.
    const recovered = quality !== 'standard' ? await waitForDownloadedImage(dispatchedAt, 120000) : null;
    if (!recovered) {
      throw new Error(`BEI generation failed: ${err.message || err}`);
    }
    console.warn(`[MythicFrame BEI] Recovered image from Downloads after error: ${recovered}`);
    const buf = fs.readFileSync(recovered);
    const mime = /\.png$/i.test(recovered) ? 'image/png' : 'image/jpeg';
    result = { success: true, image: `data:${mime};base64,${buf.toString('base64')}`, jobId: undefined, metadata: { recoveredFrom: recovered } };
    try { fs.unlinkSync(recovered); } catch {}
  }

  if (!result || !result.image) {
    throw new Error('BEI generation failed to produce a valid image for this job.');
  }

  // Save generated image to local disk in outputs/bei
  const outDir = path.join(PROJECT_ROOT, 'outputs', 'bei');
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const base64Data = result.image.replace(/^data:[^;,]+;base64,/, '');
  let buffer = Buffer.from(base64Data, 'base64');
  const isPng = result.image.startsWith('data:image/png');
  const isGif = buffer.length > 6 && buffer.toString('ascii', 0, 4) === 'GIF8';
  const isMp4 = buffer.length > 12 && buffer.toString('ascii', 4, 8) === 'ftyp';
  const isWebm = buffer.length > 4 && buffer.readUInt32BE(0) === 0x1A45DFA3;
  const isWebp = result.image.startsWith('data:image/webp') || (buffer.length > 12 && buffer.toString('utf8', 0, 4) === 'RIFF' && buffer.toString('utf8', 8, 12) === 'WEBP');
  const extension = isGif ? 'gif' : isMp4 ? 'mp4' : isWebm ? 'webm' : isPng ? 'png' : (isWebp ? 'webp' : 'jpg');
  const fileName = `bei_${Date.now()}_${Math.random().toString(36).substring(2, 6)}.${extension}`;
  const filePath = path.join(outDir, fileName);

  // Safety net: if returned payload is a low-res thumbnail (< 500 KB) and quality is ultra_original,
  // check if Chrome downloaded the full ~2.4MB master into OS Downloads folder
  if (!animated && !isGif && !isMp4 && buffer.length < 500 * 1024 && quality !== 'standard') {
    try {
      const downloadsDir = path.join(os.homedir(), 'Downloads');
      if (fs.existsSync(downloadsDir)) {
        const files = fs.readdirSync(downloadsDir)
          .filter(f => /Gemini_Generated_Image/i.test(f) && /\.(jpe?g|png)$/i.test(f))
          .map(f => {
            const fullPath = path.join(downloadsDir, f);
            const stat = fs.statSync(fullPath);
            return { fullPath, mtimeMs: stat.mtimeMs, size: stat.size };
          })
          .filter(f => Date.now() - f.mtimeMs < 90000 && f.size > 700 * 1024)
          .sort((a, b) => b.mtimeMs - a.mtimeMs);

        if (files.length > 0) {
          const masterFile = files[0];
          const masterBuffer = fs.readFileSync(masterFile.fullPath);
          buffer = masterBuffer;
          result.image = `data:image/jpeg;base64,${masterBuffer.toString('base64')}`;
          try { fs.unlinkSync(masterFile.fullPath); } catch (e) {}
        }
      }
    } catch (err) {
      console.warn('[MythicFrame BEI] Downloads safety check notice:', err);
    }
  }

  fs.writeFileSync(filePath, buffer);

  return {
    success: true,
    filePath,
    imageBase64: result.image,
    jobId: result.jobId,
    metadata: result.metadata
  };
}

/**
 * Sends a text prompt (and optional reference images for vision analysis)
 * to an active Google Gemini or ChatGPT browser session via BEI with zero API key required.
 */
export async function queryBEIText(options: BEITextOptions): Promise<BEITextResult> {
  const {
    prompt,
    images = [],
    target = 'gemini',
    accountSlot = 0,
    timeoutSeconds = 120
  } = options;

  // Process reference images (convert local file paths to base64 data URIs)
  const processedImages: string[] = [];
  for (const img of images) {
    if (img.startsWith('data:image/')) {
      processedImages.push(img);
    } else if (fs.existsSync(img)) {
      const ext = path.extname(img).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      const b64 = fs.readFileSync(img).toString('base64');
      processedImages.push(`data:${mime};base64,${b64}`);
    }
  }

  const payload = {
    prompt,
    images: processedImages,
    target,
    accountSlot,
    timeoutSeconds
  };

  const response = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/text`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const errorData: any = await response.json().catch(() => ({ message: response.statusText }));
    throw new Error(errorData.message || `BEI text query failed with status ${response.status}`);
  }

  const result: any = await response.json();
  if (!result.success || typeof result.text !== 'string') {
    throw new Error(result.error || result.message || 'BEI bridge did not return a valid text response.');
  }

  return {
    success: true,
    text: result.text,
    jobId: result.jobId
  };
}

/**
 * Triggers an opt-in Nano Banana 3 interactive editor action (object isolation,
 * brush masking, layer split, or transparent cutout) via the BEI Chrome extension.
 */
export async function executeBeiEditorAction(options: BEIEditorActionOptions): Promise<BEIGenerateResult> {
  const {
    action,
    prompt = '',
    images = [],
    coordinates,
    maskStrokes = [],
    hexColor = '',
    target = 'gemini',
    accountSlot = 0,
    timeoutSeconds = 180
  } = options;

  const processedImages: string[] = [];
  for (const img of images) {
    if (img.startsWith('data:image/')) {
      processedImages.push(img);
    } else if (fs.existsSync(img)) {
      const ext = path.extname(img).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      const b64 = fs.readFileSync(img).toString('base64');
      processedImages.push(`data:${mime};base64,${b64}`);
    }
  }

  const response = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/editor-action`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action,
      prompt,
      images: processedImages,
      coordinates,
      maskStrokes,
      hexColor,
      target,
      accountSlot,
      timeoutSeconds
    })
  });

  if (!response.ok) {
    const errorData: any = await response.json().catch(() => ({ message: response.statusText }));
    throw new Error(errorData.message || `BEI editor action failed with status ${response.status}`);
  }

  const result: any = await response.json();
  if (!result || !result.image) {
    throw new Error('BEI editor action failed to return a valid image.');
  }

  const outDir = path.join(PROJECT_ROOT, 'outputs', 'bei');
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
  }

  const base64Data = result.image.replace(/^data:image\/\w+;base64,/, '');
  const buffer = Buffer.from(base64Data, 'base64');
  const isPng = result.image.startsWith('data:image/png');
  const isWebp = result.image.startsWith('data:image/webp');
  const extension = isPng ? 'png' : (isWebp ? 'webp' : 'jpg');
  const fileName = `bei_ed_${Date.now()}_${Math.random().toString(36).substring(2, 6)}.${extension}`;
  const filePath = path.join(outDir, fileName);
  fs.writeFileSync(filePath, buffer);

  return {
    success: true,
    filePath,
    imageBase64: result.image,
    jobId: result.jobId,
    metadata: result.metadata
  };
}

