/**
 * MythicFrame BEI Bridge - Popup Logic
 * Controls localhost launchers, project folder persistence, and account email discovery.
 */

const BRIDGE_PORT = 58925;
const STUDIO_PORT = 3488;
const DEFAULT_PROJECT_DIR = "D:\\GeminiWeb\\mythicframe";

async function checkBridgeStatus() {
  const badge = document.getElementById('statusBadge');
  
  // 1. First probe background worker directly via messaging
  let workerConnected = false;
  try {
    const workerStatus = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'GET_WORKER_STATUS' }, (resp) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(resp);
      });
    });
    if (workerStatus && workerStatus.wsConnected) {
      workerConnected = true;
    }
  } catch (e) {}

  // 2. Also probe HTTP status endpoint
  let httpOk = false;
  const urls = [
    `http://127.0.0.1:${BRIDGE_PORT}/api/bei/status`,
    `http://localhost:${BRIDGE_PORT}/api/bei/status`
  ];

  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
      });
      if (res.ok) {
        httpOk = true;
        const data = await res.json();
        if (data.connected || workerConnected) {
          badge.textContent = 'Connected';
          badge.className = 'badge badge-connected';
        } else {
          badge.textContent = 'Bridge Up (No Tab)';
          badge.className = 'badge badge-connected';
        }
        const feedback = document.getElementById('launcherFeedback');
        if (feedback && feedback.dataset.isError === '1') {
          feedback.textContent = '';
          feedback.style.display = 'none';
          feedback.dataset.isError = '0';
        }
        const serverControlsRow = document.getElementById('serverControlsRow');
        if (serverControlsRow) serverControlsRow.style.display = 'flex';
        return data;
      }
    } catch (e) {}
  }

  if (workerConnected) {
    badge.textContent = 'Connected (WS)';
    badge.className = 'badge badge-connected';
  } else {
    badge.textContent = 'Offline';
    badge.className = 'badge badge-disconnected';
  }
  const serverControlsRow = document.getElementById('serverControlsRow');
  if (serverControlsRow) serverControlsRow.style.display = workerConnected ? 'flex' : 'none';
  return null;
}

async function updateTabs() {
  const geminiStatus = document.getElementById('geminiTabStatus');
  const chatgptStatus = document.getElementById('chatgptTabStatus');
  const geminiEmail = document.getElementById('geminiEmail');
  const chatgptEmail = document.getElementById('chatgptEmail');

  chrome.runtime.sendMessage({ type: 'QUERY_TABS_STATUS' }, (resp) => {
    if (chrome.runtime.lastError || !resp || !resp.tabs) {
      geminiStatus.textContent = 'Scanning...';
      chatgptStatus.textContent = 'Scanning...';
      return;
    }

    const tabs = resp.tabs || [];
    const geminiTab = tabs.find(t => t.target === 'gemini' && !t.signedOut) || tabs.find(t => t.target === 'gemini');
    const chatgptTab = tabs.find(t => t.target === 'chatgpt');
    const accounts = resp.accounts || [];

    if (geminiTab) {
      geminiStatus.textContent = geminiTab.signedOut ? 'Signed out' : 'Active (Ready)';
      geminiStatus.className = `target-status ${geminiTab.signedOut ? 'status-offline' : 'status-online'}`;
      const email = geminiTab.email || (accounts.find(a => a.slot === (geminiTab.accountSlot || 0))?.email);
      if (email) {
        geminiEmail.textContent = `📧 ${email}`;
        geminiEmail.className = 'account-email font-mono account-detected';
      } else {
        geminiEmail.textContent = `Scanning email...`;
        geminiEmail.className = 'account-email font-mono text-slate-400';
      }
    } else {
      const defaultAcc = accounts.find(a => !a.signedOut);
      geminiStatus.textContent = 'Not Open';
      geminiStatus.className = 'target-status status-offline';
      geminiEmail.textContent = defaultAcc?.email ? `📧 ${defaultAcc.email} (Opens on generate)` : 'Auto-opens in background on generate';
      geminiEmail.className = 'account-email font-mono text-slate-400';
    }

    const signedOut = accounts.filter(a => a.signedOut);
    if (signedOut.length) {
      geminiEmail.textContent += ` | Signed out: ${signedOut.map(a => `slot ${a.slot}${a.email ? ` ${a.email}` : ''}`).join(', ')}`;
    }

    if (chatgptTab) {
      chatgptStatus.textContent = 'Active (Ready)';
      chatgptStatus.className = 'target-status status-online';
      if (chatgptTab.email) {
        chatgptEmail.textContent = `📧 ${chatgptTab.email}`;
        chatgptEmail.className = 'account-email font-mono account-detected';
      } else {
        chatgptEmail.textContent = 'Session Connected';
        chatgptEmail.className = 'account-email font-mono text-slate-300';
      }
    } else {
      chatgptStatus.textContent = 'Not Detected';
      chatgptStatus.className = 'target-status status-offline';
      chatgptEmail.textContent = 'Will auto-open in Chrome on generation';
      chatgptEmail.className = 'account-email font-mono text-slate-500';
    }
  });
}

function loadProjectDirectory() {
  const dirInput = document.getElementById('projectDirInput');
  const saveStatus = document.getElementById('saveStatus');

  chrome.storage.local.get(['mythicProjectDir', 'mythicProjectDirManual'], async (result) => {
    dirInput.value = (result && result.mythicProjectDir) || '';
    saveStatus.style.display = 'none';
    if (result && result.mythicProjectDirManual && result.mythicProjectDir) return;
    // Not pinned by the user: ask the running bridge where MythicFrame lives.
    for (const port of [BRIDGE_PORT, STUDIO_PORT]) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/bei/config`, { signal: AbortSignal.timeout(1500) });
        if (!res.ok) continue;
        const cfg = await res.json();
        if (cfg && cfg.projectDir) {
          dirInput.value = cfg.projectDir;
          chrome.storage.local.set({ mythicProjectDir: cfg.projectDir });
          saveStatus.textContent = 'Auto-detected';
          saveStatus.style.display = 'inline-block';
          setTimeout(() => { saveStatus.style.display = 'none'; }, 2000);
          return;
        }
      } catch (e) {}
    }
    if (!dirInput.value) dirInput.placeholder = 'Start MythicFrame to auto-detect, or paste the folder';
  });
}

function saveProjectDirectory() {
  const dirInput = document.getElementById('projectDirInput');
  const saveStatus = document.getElementById('saveStatus');
  const path = dirInput.value.trim();

  // An empty field un-pins the folder so the bridge auto-detects it again.
  chrome.storage.local.set({ mythicProjectDir: path, mythicProjectDirManual: Boolean(path) }, () => {
    chrome.runtime.sendMessage({ type: 'SET_PROJECT_DIR', projectDir: path });
    if (!path) { loadProjectDirectory(); return; }
    saveStatus.textContent = 'Saved!';
    saveStatus.style.display = 'inline-block';
    setTimeout(() => {
      saveStatus.style.display = 'none';
    }, 2000);
  });
}

function copyProjectDirectory() {
  const dirInput = document.getElementById('projectDirInput');
  navigator.clipboard.writeText(dirInput.value.trim()).then(() => {
    const saveStatus = document.getElementById('saveStatus');
    saveStatus.textContent = 'Copied!';
    saveStatus.style.display = 'inline-block';
    setTimeout(() => {
      saveStatus.style.display = 'none';
    }, 2000);
  });
}


function loadPerformanceMetrics() {
  const workerHeapText = document.getElementById('workerHeapText');
  const activeTabsRamText = document.getElementById('activeTabsRamText');
  const systemRamText = document.getElementById('systemRamText');

  chrome.runtime.sendMessage({ type: 'GET_PERFORMANCE_METRICS' }, (metrics) => {
    if (chrome.runtime.lastError || !metrics) {
      if (workerHeapText) workerHeapText.textContent = '~20 MB (Idle)';
      if (activeTabsRamText) activeTabsRamText.textContent = '0 open (0 MB)';
      if (systemRamText) systemRamText.textContent = 'Normal';
      return;
    }

    if (workerHeapText) {
      workerHeapText.textContent = metrics.workerHeapMB 
        ? `${metrics.workerHeapMB} MB (Heap)` 
        : '< 25 MB (Idle)';
    }

    if (activeTabsRamText) {
      const activeCount = (metrics.tabsCount?.geminiActive || 0) + (metrics.tabsCount?.chatgptActive || 0);
      const discardedCount = (metrics.tabsCount?.geminiDiscarded || 0) + (metrics.tabsCount?.chatgptDiscarded || 0);
      if (activeCount === 0 && discardedCount === 0) {
        activeTabsRamText.textContent = '0 open (0 MB)';
      } else if (activeCount === 0 && discardedCount > 0) {
        activeTabsRamText.textContent = `0 active (${discardedCount} hibernated)`;
      } else {
        const hibernatedSuffix = discardedCount > 0 ? ` (${discardedCount} hibernated)` : '';
        activeTabsRamText.textContent = `${activeCount} active (~${metrics.estimatedTabRamMB} MB)${hibernatedSuffix}`;
      }
    }

    if (systemRamText) {
      if (metrics.systemMemory) {
        systemRamText.textContent = `${metrics.systemMemory.availableGB}GB free / ${metrics.systemMemory.totalGB}GB (${metrics.systemMemory.usedPercent}% used)`;
      } else {
        systemRamText.textContent = 'Available';
      }
    }
  });
}

function hibernateInactiveTabs() {
  const btn = document.getElementById('hibernateTabsBtn');
  const perfStatusBadge = document.getElementById('perfStatusBadge');
  if (btn) btn.disabled = true;

  chrome.runtime.sendMessage({ type: 'DISCARD_BEI_TABS' }, (resp) => {
    if (btn) btn.disabled = false;
    const freed = resp?.freedRamMBEstimate || 0;
    const count = resp?.discardedCount || 0;

    if (perfStatusBadge) {
      perfStatusBadge.textContent = count > 0 ? `Freed ~${freed} MB!` : 'All Tabs Clear';
      perfStatusBadge.style.display = 'inline-block';
      setTimeout(() => {
        perfStatusBadge.style.display = 'none';
      }, 2500);
    }
    loadPerformanceMetrics();
    updateTabs();
  });
}

document.addEventListener('DOMContentLoaded', () => {
  loadProjectDirectory();
  checkBridgeStatus();
  updateTabs();
  loadPerformanceMetrics();

  // Localhost Launchers
  async function launchOrOpenStudio() {
    const btn = document.getElementById('openStudioBtn');
    const feedback = document.getElementById('launcherFeedback');
    const originalHtml = btn.innerHTML;

    const showFeedback = (text, isError = false) => {
      if (feedback) {
        feedback.textContent = text;
        feedback.style.display = 'block';
        feedback.style.color = isError ? '#f87171' : '#a78bfa';
        feedback.dataset.isError = isError ? '1' : '0';
      }
    };
    if (feedback) {
      feedback.textContent = '';
      feedback.style.display = 'none';
      feedback.dataset.isError = '0';
    }

    // 1. First probe if MythicFrame Studio is already alive and running
    let isAlive = false;
    try {
      const res = await fetch(`http://127.0.0.1:${STUDIO_PORT}/api/bei/status`, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(1000)
      });
      if (res.ok) isAlive = true;
    } catch (e) {}

    if (!isAlive) {
      try {
        const res2 = await fetch(`http://localhost:${STUDIO_PORT}/api/bei/status`, {
          method: 'GET',
          headers: { 'Accept': 'application/json' },
          signal: AbortSignal.timeout(1000)
        });
        if (res2.ok) isAlive = true;
      } catch (e) {}
    }

    // If already alive: focus or open existing studio tab immediately
    if (isAlive) {
      chrome.tabs.query({ url: [`*://localhost:${STUDIO_PORT}/*`, `*://127.0.0.1:${STUDIO_PORT}/*`] }, (tabs) => {
        if (tabs && tabs.length > 0) {
          chrome.tabs.update(tabs[0].id, { active: true });
          if (tabs[0].windowId) chrome.windows.update(tabs[0].windowId, { focused: true });
        } else {
          chrome.tabs.create({ url: `http://localhost:${STUDIO_PORT}` });
        }
      });
      return;
    }

    // 2. Server is offline: initiate localhost launcher via Windows protocol handler
    btn.disabled = true;
    btn.innerHTML = `<span class="btn-icon">⏳</span><span>Starting Server...</span>`;
    showFeedback('Launching MythicFrame backend server (mythicframe://)...');

    try {
      const frame = document.createElement('iframe');
      frame.style.display = 'none';
      frame.src = 'mythicframe://launch';
      document.body.appendChild(frame);
      setTimeout(() => frame.remove(), 4000);
    } catch (e) {
      console.warn('Protocol launch iframe error:', e);
    }

    // Also try native messaging host if registered
    try {
      chrome.runtime.sendNativeMessage('com.mythicframe.launcher', { action: 'launch' }, () => {
        chrome.runtime.lastError;
      });
    } catch (e) {}

    // 3. Poll localhost health until port 3488 answers with 200 OK
    const startTime = Date.now();
    const pollTimer = setInterval(async () => {
      let ready = false;
      try {
        const ping = await fetch(`http://127.0.0.1:${STUDIO_PORT}/api/bei/status`, {
          method: 'GET',
          signal: AbortSignal.timeout(800)
        });
        if (ping.ok) ready = true;
      } catch (e) {}

      if (ready) {
        clearInterval(pollTimer);
        btn.innerHTML = `<span class="btn-icon">✓</span><span>Ready! Opening...</span>`;
        showFeedback('Server online! Opening MythicFrame Studio...');
        setTimeout(() => {
          chrome.tabs.create({ url: `http://localhost:${STUDIO_PORT}` });
          btn.disabled = false;
          btn.innerHTML = originalHtml;
          checkBridgeStatus();
          setTimeout(() => { if (feedback) feedback.style.display = 'none'; }, 3000);
        }, 700);
        return;
      }

      const elapsed = Math.round((Date.now() - startTime) / 1000);
      btn.innerHTML = `<span class="btn-icon">⏳</span><span>Starting Server (${elapsed}s)...</span>`;

      if (elapsed > 25) {
        clearInterval(pollTimer);
        btn.disabled = false;
        btn.innerHTML = originalHtml;
        showFeedback('⚠️ Server not responding. Run run.bat in project folder once to start and register 1-click launcher.', true);
      }
    }, 900);
  }

  document.getElementById('openStudioBtn').addEventListener('click', launchOrOpenStudio);

  document.getElementById('openBridgeBtn').addEventListener('click', () => {
    chrome.tabs.create({ url: `http://localhost:${BRIDGE_PORT}/api/bei/status` });
  });

  // Stop / restart the MythicFrame server through the bridge. Running jobs are kept unless the user confirms.
  async function controlServer(action) {
    const feedback = document.getElementById('launcherFeedback');
    const show = (text, isError = false) => {
      if (!feedback) return;
      feedback.textContent = text;
      feedback.style.display = 'block';
      feedback.style.color = isError ? '#f87171' : '#4ade80';
      feedback.dataset.isError = isError ? '1' : '0';
    };
    if (feedback) {
      feedback.textContent = '';
      feedback.style.display = 'none';
      feedback.dataset.isError = '0';
    }
    const call = (force) => fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/server/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force, reason: 'extension popup' }), signal: AbortSignal.timeout(5000)
    });
    try {
      let res = await call(false);
      if (res.status === 409) {
        const body = await res.json().catch(() => ({}));
        const n = (body.pendingJobs || []).length;
        if (!confirm(`${n} job(s) are still running. ${action === 'restart' ? 'Restart' : 'Stop'} anyway? They will be cancelled.`)) {
          show(`${action === 'restart' ? 'Restart' : 'Stop'} cancelled: ${n} job(s) running.`, true);
          return;
        }
        res = await call(true);
      }
      if (!res.ok) { show(`Server refused: HTTP ${res.status}`, true); return; }
      if (action === 'stop') {
        show('MythicFrame server stopped.');
        setTimeout(() => { checkBridgeStatus(); if (feedback && feedback.dataset.isError !== '1') feedback.style.display = 'none'; }, 2500);
        return;
      }
      show('Restarting MythicFrame server...');
      const start = Date.now();
      while (Date.now() - start < 45000) {
        await new Promise(r => setTimeout(r, 1500));
        try {
          const st = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/status`, { signal: AbortSignal.timeout(1000) });
          if (st.ok && Date.now() - start > 3000) {
            show('MythicFrame server restarted.');
            checkBridgeStatus();
            setTimeout(() => { if (feedback && feedback.dataset.isError !== '1') feedback.style.display = 'none'; }, 3000);
            return;
          }
        } catch (e) {}
      }
      show('Server did not come back within 45s. Use Launch MythicFrame Studio.', true);
    } catch (e) {
      show(action === 'stop' ? 'Server is not running.' : 'Server is not running. Use Launch MythicFrame Studio to start it.', true);
    }
  }
  document.getElementById('restartServerBtn').addEventListener('click', () => controlServer('restart'));
  document.getElementById('stopServerBtn').addEventListener('click', () => controlServer('stop'));

  async function captureGeminiUi() {
    const feedback = document.getElementById('launcherFeedback');
    const show = (text, isError = false) => {
      if (!feedback) return;
      feedback.textContent = text;
      feedback.style.display = 'block';
      feedback.style.color = isError ? '#f87171' : '#4ade80';
      feedback.dataset.isError = isError ? '1' : '0';
    };
    try {
      const active = await chrome.tabs.query({ active: true, currentWindow: true });
      let tab = active.find(t => (t.url || '').includes('gemini.google.com'));
      if (!tab) {
        const all = await chrome.tabs.query({ url: '*://gemini.google.com/*' });
        tab = all[0];
      }
      if (!tab || !tab.id) { show('No open Gemini tab found.', true); return; }
      let snapshot = null;
      try {
        const resp = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Capture timed out')), 4000);
          chrome.tabs.sendMessage(tab.id, { action: 'CAPTURE_DOM_SNAPSHOT', data: { reason: 'manual' } }, (r) => {
            clearTimeout(timer);
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else resolve(r);
          });
        });
        if (resp && resp.success && resp.snapshot) snapshot = resp.snapshot;
      } catch (e) {}
      // Fallback: run directly in the tab so capture works even if the Gemini tab wasn't refreshed after extension reload.
      if (!snapshot && chrome.scripting && chrome.scripting.executeScript) {
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: () => {
            const red = (s) => String(s || '').replace(/[\w.-]+@[\w.-]+\.\w+/g, '[EMAIL]').trim().slice(0, 120);
            const info = (el) => !el ? null : ({
              tag: el.tagName.toLowerCase(),
              id: el.id || undefined,
              cls: typeof el.className === 'string' ? el.className.trim().slice(0, 120) : undefined,
              role: el.getAttribute('role') || undefined,
              testId: el.getAttribute('data-test-id') || el.getAttribute('data-testid') || undefined,
              aria: red(el.getAttribute('aria-label')) || undefined,
              tooltip: red(el.getAttribute('mattooltip') || el.getAttribute('title')) || undefined,
              href: el.getAttribute('href') ? (el.getAttribute('href').match(/\/app\/[a-zA-Z0-9_-]+/) ? '/app/[CHAT_ID]' : el.getAttribute('href')) : undefined,
              text: red(el.textContent) || undefined,
              icon: el.querySelector('mat-icon')?.getAttribute('fonticon') || el.querySelector('mat-icon')?.getAttribute('data-mat-icon-name') || red(el.querySelector('mat-icon')?.textContent) || undefined
            });
            const composer = document.querySelector("rich-textarea div[contenteditable='true'], div[contenteditable='true'][role='textbox'], rich-textarea");
            const chain = [];
            for (let n = composer, i = 0; n && i < 8; n = n.parentElement, i++) chain.push(info(n));
            const root = composer?.closest('.bottom-container, input-container, input-area-v2, .input-area, .chat-input-container, form') || document.body;
            const lastResp = Array.from(document.querySelectorAll('model-response')).at(-1);
            const navLink = document.querySelector('nav a[href*="/app/"], [role="navigation"] a[href*="/app/"], bard-sidenav a[href*="/app/"]');
            return {
              reason: 'manual_fallback',
              capturedAt: new Date().toISOString(),
              url: window.location.pathname.replace(/\/app\/[a-zA-Z0-9_-]+/, '/app/[CHAT_ID]'),
              viewport: { w: window.innerWidth, h: window.innerHeight },
              composerChain: chain,
              composerRoot: info(root),
              composerButtons: Array.from(root.querySelectorAll('button, [role="button"], mat-chip, mat-chip-row, input[type="file"]')).map(info),
              overlayItems: Array.from(document.querySelectorAll('.cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="option"], .cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container button')).map(info),
              respCustomTags: lastResp ? Array.from(new Set(Array.from(lastResp.querySelectorAll('*')).map(e => e.tagName.toLowerCase()).filter(t => t.includes('-')))).slice(0, 25) : [],
              respMedia: lastResp ? Array.from(lastResp.querySelectorAll('img, video, canvas, source, generated-video, button, [class*="gif" i], [class*="video" i]')).slice(0, 30).map(info) : [],
              sidebarSample: navLink ? { link: info(navLink), parent: info(navLink.parentElement), nav: info(navLink.closest('nav, [role="navigation"], bard-sidenav, mat-sidenav')) } : null
            };
          }
        });
        snapshot = results && results[0] && results[0].result ? results[0].result : null;
      }
      if (!snapshot) { show('Could not capture Gemini UI (reload the Gemini tab).', true); return; }
      try {
        const save = await fetch(`http://127.0.0.1:${BRIDGE_PORT}/api/bei/dom-snapshot`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'manual', snapshot }),
          signal: AbortSignal.timeout(3000)
        });
        if (save.ok) {
          const data = await save.json().catch(() => ({}));
          show(`Saved UI snapshot: ${data.file || 'logs/dom'}`);
          setTimeout(() => { if (feedback && feedback.dataset.isError !== '1') feedback.style.display = 'none'; }, 3500);
          return;
        }
      } catch (e) {}
      // Bridge offline fallback: download snapshot JSON directly.
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `gemini_dom_${Date.now()}.json` });
      a.click();
      show('Bridge offline; downloaded UI snapshot JSON.');
    } catch (e) {
      show(`Capture failed: ${e.message || e}`, true);
    }
  }
  const captureUiBtn = document.getElementById('captureUiBtn');
  if (captureUiBtn) captureUiBtn.addEventListener('click', captureGeminiUi);

  async function openBeiFolder() {
    const feedback = document.getElementById('launcherFeedback');
    const showFeedback = (text, isError = false) => {
      if (feedback) {
        feedback.textContent = text;
        feedback.style.display = 'block';
        feedback.style.color = isError ? '#f87171' : '#4ade80';
      }
    };

    const endpoints = [
      `http://127.0.0.1:${BRIDGE_PORT}/api/bei/open-folder`,
      `http://127.0.0.1:${STUDIO_PORT}/api/bei/open-folder`
    ];

    for (const url of endpoints) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Accept': 'application/json' },
          signal: AbortSignal.timeout(2000)
        });
        if (res.ok) {
          const data = await res.json();
          showFeedback(`Opened: ${data.path || 'outputs/bei'}`);
          setTimeout(() => { if (feedback) feedback.style.display = 'none'; }, 3000);
          return;
        }
      } catch (e) {}
    }

    const dirInput = document.getElementById('projectDirInput');
    const baseDir = (dirInput && dirInput.value.trim()) || DEFAULT_PROJECT_DIR;
    const fallbackPath = `${baseDir.replace(/[\\/]+$/, '')}\\outputs\\bei`;
    try { await navigator.clipboard.writeText(fallbackPath); } catch (e) {}
    showFeedback(`⚠️ Bridge offline. Path copied: ${fallbackPath}`, true);
  }

  document.getElementById('openBeiFolderBtn')?.addEventListener('click', openBeiFolder);

  // Project Folder settings
  document.getElementById('saveProjectDirBtn').addEventListener('click', saveProjectDirectory);
  document.getElementById('copyProjectDirBtn').addEventListener('click', copyProjectDirectory);

  // Tabs management
  document.getElementById('openGeminiBtn').addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://gemini.google.com/u/0/app' });
  });

  document.getElementById('openChatgptBtn').addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://chatgpt.com/' });
  });

  // Performance / Memory Management
  document.getElementById('hibernateTabsBtn')?.addEventListener('click', hibernateInactiveTabs);

  // Selector Health Diagnostic
  async function runSelectorDiagnostic() {
    const btn = document.getElementById('runDiagnosticBtn');
    const resultsDiv = document.getElementById('diagnosticResults');
    const hint = document.getElementById('diagnosticHint');
    const diagComposer = document.getElementById('diagComposer');
    const diagSend = document.getElementById('diagSend');
    const diagUpload = document.getElementById('diagUpload');

    if (btn) btn.textContent = 'Testing...';
    if (resultsDiv) resultsDiv.style.display = 'grid';

    try {
      const tabs = await chrome.tabs.query({ url: '*://gemini.google.com/*' });
      if (!tabs || tabs.length === 0) {
        if (hint) hint.textContent = '⚠️ No Google Gemini tab open in Chrome. Open Gemini first.';
        if (diagComposer) { diagComposer.textContent = 'Tab Missing'; diagComposer.style.color = '#f87171'; }
        if (diagSend) { diagSend.textContent = 'Tab Missing'; diagSend.style.color = '#f87171'; }
        if (diagUpload) { diagUpload.textContent = 'Tab Missing'; diagUpload.style.color = '#f87171'; }
        if (btn) btn.textContent = 'Run Test';
        return;
      }

      const activeGeminiTab = tabs[0];
      chrome.tabs.sendMessage(activeGeminiTab.id, { action: 'CHECK_SELECTOR_HEALTH' }, (resp) => {
        if (btn) btn.textContent = 'Run Test';
        if (chrome.runtime.lastError || !resp || !resp.selectors) {
          if (hint) hint.textContent = '⚠️ Could not reach Gemini tab. Refresh the tab or wait for it to load.';
          return;
        }
        const s = resp.selectors;
        if (diagComposer) {
          diagComposer.textContent = s.composer.ok ? '✓ OK' : '✗ Missed';
          diagComposer.style.color = s.composer.ok ? '#4ade80' : '#f87171';
        }
        if (diagSend) {
          diagSend.textContent = s.sendButton.ok ? '✓ OK' : '✗ Missed';
          diagSend.style.color = s.sendButton.ok ? '#4ade80' : '#f87171';
        }
        if (diagUpload) {
          diagUpload.textContent = s.uploadTrigger.ok ? '✓ OK' : '✗ Missed';
          diagUpload.style.color = s.uploadTrigger.ok ? '#4ade80' : '#f87171';
        }
        if (hint) {
          const allOk = s.composer.ok && s.sendButton.ok && s.uploadTrigger.ok;
          hint.textContent = allOk 
            ? `✓ All DOM selectors healthy on Tab #${activeGeminiTab.id}. Ready for generation!`
            : `⚠️ Some selectors missed. Dynamic multi-fallbacks are engaged.`;
        }
      });
    } catch (err) {
      if (btn) btn.textContent = 'Run Test';
      if (hint) hint.textContent = `Diagnostic error: ${err.message}`;
    }
  }

  document.getElementById('runDiagnosticBtn')?.addEventListener('click', runSelectorDiagnostic);

  // Reconnect & Refresh
  document.getElementById('reconnectBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'RECONNECT_BRIDGE' });
    setTimeout(() => {
      checkBridgeStatus();
      updateTabs();
      loadPerformanceMetrics();
    }, 800);
  });

  document.getElementById('refreshBtn').addEventListener('click', () => {
    checkBridgeStatus();
    updateTabs();
    loadPerformanceMetrics();
  });

  document.getElementById('reloadExtBtn')?.addEventListener('click', () => {
    chrome.runtime.reload();
  });

  // Character Cutout Mode toggle & 1-click cancel
  const cutoutToggle = document.getElementById('cutoutModeToggle');
  const cutoutBadge = document.getElementById('cutoutModeBadge');
  const cancelCutoutBtn = document.getElementById('cancelCutoutModeBtn');

  function renderCutoutModeUI(enabled) {
    if (cutoutToggle) cutoutToggle.checked = Boolean(enabled);
    if (cutoutBadge) {
      cutoutBadge.textContent = enabled ? 'Active' : 'Off';
      cutoutBadge.className = enabled ? 'badge badge-connected' : 'badge badge-disconnected';
    }
    if (cancelCutoutBtn) {
      if (enabled) {
        cancelCutoutBtn.textContent = 'Cancel Cutout Mode (Turn Off)';
        cancelCutoutBtn.className = 'action-btn action-btn-danger';
      } else {
        cancelCutoutBtn.textContent = 'Enable Cutout Mode';
        cancelCutoutBtn.className = 'action-btn action-btn-accent';
      }
    }
  }

  function setCutoutMode(enabled) {
    const next = Boolean(enabled);
    renderCutoutModeUI(next);
    chrome.storage.local.set({ cleanCutoutMode: next });
    chrome.runtime.sendMessage({ type: 'SET_CLEAN_CUTOUT_MODE', enabled: next });
  }

  chrome.storage.local.get(['cleanCutoutMode'], (res) => {
    const initial = (res && typeof res.cleanCutoutMode === 'boolean') ? res.cleanCutoutMode : true;
    renderCutoutModeUI(initial);
  });

  cutoutToggle?.addEventListener('change', (e) => {
    setCutoutMode(e.target.checked);
  });

  cancelCutoutBtn?.addEventListener('click', () => {
    const currentlyEnabled = cutoutToggle ? cutoutToggle.checked : true;
    setCutoutMode(!currentlyEnabled);
  });

  // No AI Slop Mode toggle
  const noAiSlopToggle = document.getElementById('noAiSlopModeToggle');
  const noAiSlopBadge = document.getElementById('noAiSlopModeBadge');

  function renderNoAiSlopModeUI(enabled) {
    if (noAiSlopToggle) noAiSlopToggle.checked = Boolean(enabled);
    if (noAiSlopBadge) {
      noAiSlopBadge.textContent = enabled ? 'Active' : 'Off';
      noAiSlopBadge.className = enabled ? 'badge badge-connected' : 'badge badge-disconnected';
    }
  }

  function setNoAiSlopMode(enabled) {
    const next = Boolean(enabled);
    renderNoAiSlopModeUI(next);
    chrome.storage.local.set({ noAiSlopMode: next });
    chrome.runtime.sendMessage({ type: 'SET_NO_AI_SLOP_MODE', enabled: next });
  }

  chrome.storage.local.get(['noAiSlopMode'], (res) => {
    const initial = (res && typeof res.noAiSlopMode === 'boolean') ? res.noAiSlopMode : false;
    renderNoAiSlopModeUI(initial);
  });

  noAiSlopToggle?.addEventListener('change', (e) => {
    setNoAiSlopMode(e.target.checked);
  });
});
