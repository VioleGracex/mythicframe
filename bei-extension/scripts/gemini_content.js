/**
 * MythicFrame BEI Bridge - Gemini Web Content Script
 * Injected into https://gemini.google.com/*
 * Resilient against context reloads, tab navigation, and service worker restarts.
 */

(() => {
  if (window.__MYTHIC_BEI_GEMINI_INITIALIZED__) {
    console.log('[MythicFrame BEI] Gemini content script already initialized on tab. Skipping duplicate attach.');
    return;
  }
  window.__MYTHIC_BEI_GEMINI_INITIALIZED__ = true;

  // After the extension is reloaded or updated, the old copy of this script keeps running in the tab
  // next to the new one, and both act on the same page (one clicked old sidebar chats). An orphaned copy
  // loses chrome.runtime.id: stop it from touching the page.
  let contextDead = false;
  const cancelledInPage = new Set();
  const contextAlive = () => {
    if (contextDead) return false;
    try { if (chrome.runtime && chrome.runtime.id) return true; } catch (e) {}
    contextDead = true;
    try { if (window.__MYTHIC_BEI_ACTIVE_INTERVAL__) clearInterval(window.__MYTHIC_BEI_ACTIVE_INTERVAL__); } catch (e) {}
    console.warn('[MythicFrame BEI] Extension was reloaded; this old script copy stops acting on the page.');
    return false;
  };
  const contextWatch = setInterval(() => { if (!contextAlive()) clearInterval(contextWatch); }, 2000);
  const navigateCleanChat = (prefix) => {
    if (!contextAlive()) return;
    try { chrome.runtime.sendMessage({ type: 'NAV_TRACE', data: { jobId: activeRunningJobId, kind: 'mythic_location_assign', from: window.location.pathname, to: `${prefix || ''}/app`, stack: (new Error().stack || '').split('\n').slice(1, 5).join(' <- ') } }); } catch (e) {}
    window.location.assign(`${prefix || ''}/app`);
  };
  // Forward page navigation traces (page_hook.js, MAIN world) to the audit log while a job runs.
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'MYTHIC_BEI_PAGE' || e.data.type !== 'NAV_TRACE') return;
    if (!contextAlive()) return;
    const d = e.data;
    try { chrome.runtime.sendMessage({ type: 'NAV_TRACE', data: { jobId: activeRunningJobId || recoveringJobId || null, kind: d.kind, from: d.from, to: d.to, stack: d.stack, lastClick: d.lastClick } }); } catch (err) {}
  });

  const protocol = globalThis.__MYTHIC_BEI__ || {
    extractGeminiAccountSlot: () => 0,
    isGeneratedImage: (img) => img && (img.src || '').includes('googleusercontent.com'),
    imageToBase64: async (img) => img.src,
    fetchBlobAsBase64: async (url) => url
  };

  console.log(`[MythicFrame BEI] Gemini content script attached to slot /u/${protocol.extractGeminiAccountSlot(window.location.href)}/`);

  // â”€â”€â”€ FAKE ACTIVE MODE â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Prevents Chromium & Angular/Gemini from sleeping or throttling background tabs.
  // 1. Spoofs document.hidden, document.visibilityState to always report active.
  // 2. Plays an inaudible AudioContext oscillator buffer, which Chromium treats as
  //    media playback and grants high CPU priority / exempts from timer throttling.
  try {
    Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
    Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
    Object.defineProperty(document, 'webkitHidden', { get: () => false, configurable: true });
    Object.defineProperty(document, 'webkitVisibilityState', { get: () => 'visible', configurable: true });
    window.addEventListener('visibilitychange', (e) => e.stopImmediatePropagation(), true);
  } catch (e) {}

  let silentAudioCtx = null;
  function ensureBackgroundCpuAwake() {
    try {
      // Chrome Autoplay Policy Guard: Never instantiate or resume AudioContext without user activation
      if (typeof navigator !== 'undefined' && navigator.userActivation && !navigator.userActivation.hasBeenActive) {
        return;
      }
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass && (!silentAudioCtx || silentAudioCtx.state === 'closed')) {
        silentAudioCtx = new AudioContextClass();
        const osc = silentAudioCtx.createOscillator();
        const gain = silentAudioCtx.createGain();
        gain.gain.value = 0.00001; // Inaudible
        osc.connect(gain);
        gain.connect(silentAudioCtx.destination);
        try {
          osc.start();
        } catch (e) {}
        if (silentAudioCtx.state === 'suspended') {
          silentAudioCtx.resume().catch(() => {});
        }
      }
    } catch (e) {}
  }

  // Defer AudioContext background wake until user interaction to comply with Chrome Autoplay policy
  try {
    const onUserInteraction = () => {
      ensureBackgroundCpuAwake();
    };
    window.addEventListener('click', onUserInteraction, { capture: true, passive: true, once: true });
    window.addEventListener('keydown', onUserInteraction, { capture: true, passive: true, once: true });
  } catch (e) {}

  // Tier detection for the CURRENT Gemini UI (the old "Gemini Advanced" label no longer exists):
  //   - Paid plans show a "PRO" / "ULTRA" badge (or "Google AI Pro/Ultra" text) in the top bar.
  //   - Free accounts show an "Upgrade" button in the top bar.
  //   - Neither visible (page still hydrating, layout changed) -> 'unknown'.
  function extractAccountTierAndCapabilities() {
    const result = (tier) => ({
      tier,
      capabilities: { image: true, video: tier === 'pro', music: true, text: true }
    });
    try {
      const isVisible = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const inTopBar = (el) => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.top < 110;
      };
      const textOf = (el) => (el.innerText || el.textContent || '').trim();

      // 1. Paid badge in the top bar / next to the Gemini logo.
      const badgeCandidates = document.querySelectorAll('span, div, a, button, [class*="badge" i], [class*="pill" i]');
      for (const el of badgeCandidates) {
        if (el.children.length > 2) continue;
        const t = textOf(el);
        if (!t || t.length > 24) continue;
        if (/^(pro|ultra)$/i.test(t) || /^google ai (pro|ultra)$/i.test(t) || /^gemini (advanced|pro|ultra)$/i.test(t)) {
          if (isVisible(el) && inTopBar(el)) return result('pro');
        }
      }
      const proLabel = document.querySelector('[aria-label*="Google AI Pro" i], [aria-label*="Google AI Ultra" i], [aria-label*="Gemini Advanced" i], .bard-advanced-logo');
      if (proLabel && isVisible(proLabel)) return result('pro');

      // 2. Free plan: visible "Upgrade" button in the top bar.
      const upgradeCandidates = document.querySelectorAll('button, a, [role="button"]');
      for (const el of upgradeCandidates) {
        const t = textOf(el);
        const aria = (el.getAttribute('aria-label') || '').trim();
        if ((/^upgrade$/i.test(t) || /^upgrade/i.test(aria) || /upgrade to google ai/i.test(aria)) && isVisible(el) && inTopBar(el)) {
          return result('free');
        }
      }
      return result('unknown');
    } catch (e) {
      return result('unknown');
    }
  }
  window.__MYTHIC_BEI_GET_TIER__ = extractAccountTierAndCapabilities;

  function extractActiveChatName() {
    try {
      // 1. Check selected conversation item in sidebar
      const activeItem = document.querySelector(
        '.conversation-container.selected, .recent-item.selected, .recent-item[aria-selected="true"], [role="navigation"] [aria-selected="true"], mat-list-item.selected'
      );
      if (activeItem) {
        const text = (activeItem.getAttribute('aria-label') || activeItem.textContent || '').trim();
        if (text && text.length > 1 && !text.toLowerCase().includes('new chat') && !text.toLowerCase().includes('gemini')) {
          return text.replace(/\s+/g, ' ').substring(0, 80);
        }
      }

      // 2. Clean document.title: "Gemini - The Cartographer's Peaceful Tea Break" -> "The Cartographer's Peaceful Tea Break"
      if (document.title && document.title.trim()) {
        let t = document.title.trim();
        t = t.replace(/^Gemini\s*[-–—|•]\s*/i, '').replace(/\s*[-–—|•]\s*Gemini$/i, '').trim();
        if (t && t.toLowerCase() !== 'gemini' && t.length > 2) {
          return t.substring(0, 80);
        }
      }

      // 3. Fallback: URL conversation ID
      const convId = protocol.extractConversationId ? protocol.extractConversationId(window.location.href) : null;
      if (convId) return `Chat ${convId.substring(0, 8)}`;
    } catch (e) {}
    return 'New Chat';
  }

  window.__MYTHIC_BEI_GET_CHAT_NAME__ = extractActiveChatName;

  const COMPOSER_SELECTORS = [
    "rich-textarea div[contenteditable='true']",
    "div[contenteditable='true'][role='textbox']",
    "[role='textbox'][contenteditable='true']",
    "rich-textarea p",
    "div[contenteditable='true']",
    ".ql-editor[contenteditable='true']",
    "[data-placeholder][contenteditable='true']",
    ".input-area div[contenteditable='true']",
    "textarea[aria-label*='prompt' i]",
    "textarea[placeholder*='prompt' i]",
    "textarea[aria-label*='ask' i]",
    "textarea[placeholder*='ask' i]",
    "textarea"
  ];

  const SEND_BUTTON_SELECTORS = [
    "button[aria-label*='Send' i]",
    "button[aria-label*='Submit' i]",
    "button[aria-label*='إرسال' i]",
    "button[aria-label*='Отправить' i]",
    "button[aria-label*='Envoyer' i]",
    "button[aria-label*='Enviar' i]",
    "button[aria-label*='Senden' i]",
    "button[data-tooltip*='Send' i]",
    "button[data-tooltip*='Отправить' i]",
    "button[title*='Send' i]",
    "button[title*='Отправить' i]",
    "button.send-button",
    "[data-test-id='send-button']",
    "[data-testid='send-button']",
    "button.mat-mdc-icon-button[aria-label*='Send' i]",
    "button.mat-mdc-icon-button[aria-label*='Отправить' i]",
    "button.mat-mdc-icon-button[aria-label*='إرسال' i]",
    ".input-area button[aria-label*='Send' i]",
    ".input-area button[aria-label*='Отправить' i]",
    ".input-area button[aria-label*='إرسال' i]",
    "button:has(mat-icon[data-mat-icon-name='send'])",
    "button:has(svg.send-icon)",
    ".send-button-container button"
  ];

  const UPLOAD_BUTTON_SELECTORS = [
    "button[aria-label*='Add files' i]",
    "button[aria-label*='Add image' i]",
    "button[aria-label*='Upload image' i]",
    "button[aria-label*='Upload files' i]",
    "button[aria-label*='Upload file' i]",
    "button[aria-label*='Upload' i]",
    "button[aria-label*='Attach' i]",
    "button[aria-label*='Ø¥Ø±ÙØ§Ù‚' i]",
    "button[aria-label*='Ø¥Ø¶Ø§ÙØ©' i]",
    "button.uploader-button",
    "[data-test-id*='upload-button']",
    "[data-test-id*='add-file']",
    "[data-testid*='upload-button']",
    "button[mattooltip*='Upload' i]",
    "button[mattooltip*='Add files' i]"
  ];

  const GEMINI_REFUSAL_PATTERNS = [
    /cannot generate/i,
    /unable to generate/i,
    /can't edit/i,
    /cannot edit/i,
    /can't create or edit/i,
    /unable to edit/i,
    /based on uploaded/i,
    /violates our safety/i,
    /violates safety/i,
    /content policy/i,
    /against our policies/i,
    /against my policies/i,
    /against our safety/i,
    /safety guidelines/i,
    /i am unable to create/i,
    /i'm unable to create/i,
    /i cannot create/i,
    /can't create an image/i,
    /can't generate/i,
    /i'm unable to fulfill/i,
    /i cannot fulfill/i,
    /i am sorry, but i cannot/i,
    /i'm sorry, but i cannot/i,
    /not allowed to generate/i,
    /i am unable to assist with/i,
    /safety reasons/i,
    /restricted content/i,
    /не уда(?:лось|ется) создать/i,
    /не уда(?:лось|ется) сгенерировать/i,
    /нарушает политик/i,
    /правила безопасности/i,
    /не могу создать/i,
    /не могу сгенерировать/i
  ];

  const GEMINI_RATE_LIMIT_PATTERNS = [
    /reached your daily limit/i,
    /rate limit exceeded/i,
    /try again later/i,
    /exceeded your limit/i,
    /exceeded your quota/i,
    /usage limit reached/i,
    /daily limit reached/i,
    /limit reached/i,
    /as soon as your limit resets/i,
    /until your limit resets/i,
    /limit resets/i,
    /reached the limit/i,
    /hit your limit/i,
    /too many requests/i,
    /temporarily unavailable/i,
    /достигнут дневной лимит/i,
    /превышен лимит/i,
    /повторите попытку позже/i,
    /лимит исчерпан/i
  ];

  // Definitive account-limit replies. Checked on every poll, even while Gemini still shows a
  // stop button / loader (the old code only read the reply once Gemini looked finished, so a
  // limit reply was treated as "stuck" for 180s and the prompt was re-sent to the same account).
  const GEMINI_HARD_LIMIT_PATTERNS = [
    /limit resets/i,
    /reached your (daily |image |usage )?limit/i,
    /(daily|usage|image generation) limit reached/i,
    /exceeded your (limit|quota)/i,
    /hit your limit/i,
    /create more images (as soon as|when|once|after)/i,
    /достигнут дневной лимит/i,
    /лимит исчерпан/i
  ];

  /** Returns the text of a NEW model response that is an account-limit reply, or ''. */
  function findLimitReply(existingResponseSet) {
    const els = Array.from(document.querySelectorAll('model-response, message-content, div.response-container, [data-test-id*="response"]'))
      .filter(r => !existingResponseSet.has(r) && !r.closest('user-query, .user-query, .chat-input-container'));
    for (let i = els.length - 1; i >= 0; i--) {
      const text = (els[i].innerText || els[i].textContent || '').trim();
      if (text && text.length < 1500 && GEMINI_HARD_LIMIT_PATTERNS.some(p => p.test(text))) return text;
    }
    return '';
  }

  // Gemini's quota banner above the input box: "Limit reached · Resets 4:15 PM".
  const COMPOSER_LIMIT_RE = /limit reached|reached your (daily |image |usage )?limit|limit resets|лимит (исчерпан|достигнут)|достигнут[а-я ]*лимит/i;

  /** Text of Gemini's in-composer limit banner, or ''. findLimitReply skips the input area, so this reads it. */
  function findComposerLimitBanner() {
    const composer = getComposerElement();
    if (!composer) return '';
    const own = (composer.innerText || composer.textContent || '').trim();
    let node = composer.parentElement;
    for (let depth = 0; node && depth < 10; depth++, node = node.parentElement) {
      if (node.matches && node.matches('model-response, user-query, main, body')) break;
      let text = node.innerText || node.textContent || '';
      if (own) text = text.split(own).join(' ');
      if (text.length > 1200) break;
      const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
      const i = lines.findIndex(l => l.length < 200 && COMPOSER_LIMIT_RE.test(l));
      if (i >= 0) {
        let out = lines[i];
        if (!/reset|сброс/i.test(out) && lines[i + 1] && /reset|сброс/i.test(lines[i + 1])) out += ' · ' + lines[i + 1];
        return out.slice(0, 200);
      }
    }
    return '';
  }

  /** Lower-case words only, so markdown and punctuation differences don't matter when comparing prompts. */
  function normalizeForMatch(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9а-яё]+/gi, ' ').trim();
  }

  const GEMINI_CANCELLATION_PATTERNS = [
    /response generation stopped/i,
    /generation stopped/i,
    /generation was stopped/i,
    /response was stopped/i,
    /stopped generating/i,
    /stopped response/i,
    /генерация остановлена/i,
    /ответ остановлен/i,
    /создание остановлено/i
  ];

  const GEMINI_TIER_RESTRICTION_PATTERNS = [
    /video generation is only available with gemini advanced/i,
    /video generation requires gemini advanced/i,
    /only available with gemini advanced/i,
    /upgrade to gemini advanced to generate videos/i,
    /upgrade to gemini advanced to create videos/i,
    /upgrade to gemini advanced/i,
    /video generation limit reached/i,
    /reached your video generation limit/i,
    /video limit reached/i,
    /not supported for your account/i
  ];

  const STOP_BUTTON_SELECTORS = [
    "button[aria-label*='Stop' i]",
    "button[aria-label*='Остановить' i]",
    "button[aria-label*='Стоп' i]",
    "button[mattooltip*='Остановить' i]",
    "button[mattooltip*='Стоп' i]",
    "[aria-label*='Остановить ответ' i]",
    "[aria-label*='Остановить генерацию' i]",
    "button[aria-label*='Ø¥ÙŠÙ‚Ø§Ù' i]",
    "button[data-test-id*='stop']",
    "button[mattooltip*='Stop' i]",
    "button[mattooltip*='Ø¥ÙŠÙ‚Ø§Ù' i]",
    "button.stop-button",
    ".stop-response-button",
    "[aria-label*='Stop response' i]",
    "[aria-label*='Stop generation' i]",
    "[aria-label*='Ø¥ÙŠÙ‚Ø§Ù Ø§Ù„Ø±Ø¯' i]"
  ];

  function isStopButtonElement(target) {
    if (!target) return false;
    const btn = target.closest(STOP_BUTTON_SELECTORS.join(', '));
    if (btn) return true;
    const anyBtn = target.closest('button, [role="button"]');
    if (anyBtn) {
      const aria = (anyBtn.getAttribute('aria-label') || '').toLowerCase();
      const tooltip = (anyBtn.getAttribute('mattooltip') || '').toLowerCase();
      const text = (anyBtn.innerText || anyBtn.textContent || '').trim().toLowerCase();
      if (aria.includes('stop') || aria.includes('Ø¥ÙŠÙ‚Ø§Ù') || tooltip.includes('stop') || tooltip.includes('Ø¥ÙŠÙ‚Ø§Ù') || text === 'stop' || text === 'stop response' || text === 'Ø¥ÙŠÙ‚Ø§Ù') {
        return true;
      }
      const icon = anyBtn.querySelector('mat-icon, svg, i');
      if (icon) {
        const iconName = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').toLowerCase();
        if (iconName.includes('stop')) return true;
      }
    }
    return false;
  }

  function clickStopButton() {
    console.log('[MythicFrame BEI] Attempting to click native Stop button in Gemini Web...');
    let clicked = false;
    for (const sel of STOP_BUTTON_SELECTORS) {
      try {
        const btn = document.querySelector(sel);
        if (btn && btn.offsetParent !== null && !btn.disabled) {
          console.log('[MythicFrame BEI] Clicking Stop button via selector:', sel);
          btn.click();
          btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          clicked = true;
          break;
        }
      } catch (e) {}
    }

    if (!clicked) {
      const allButtons = document.querySelectorAll('button, [role="button"]');
      for (const btn of allButtons) {
        if (isStopButtonElement(btn) && btn.offsetParent !== null && !btn.disabled) {
          console.log('[MythicFrame BEI] Clicking Stop button via element match:', btn);
          btn.click();
          btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
          clicked = true;
          break;
        }
      }
    }

    // Follow-up pulse 250ms later in case the UI is mid-transition
    setTimeout(() => {
      for (const sel of STOP_BUTTON_SELECTORS) {
        try {
          const btn = document.querySelector(sel);
          if (btn && btn.offsetParent !== null && !btn.disabled) {
            btn.click();
          }
        } catch (e) {}
      }
    }, 250);

    return clicked;
  }

  function getStopButton() {
    try {
      const candidates = Array.from(document.querySelectorAll(STOP_BUTTON_SELECTORS.join(', ')));
      for (const btn of candidates) {
        if (btn && btn.offsetParent !== null && !btn.disabled) return btn;
      }
      const composerButtons = Array.from(document.querySelectorAll('.input-area button, .bottom-container button, .chat-input-container button, form button'));
      for (const btn of composerButtons) {
        if (isStopButtonElement(btn) && btn.offsetParent !== null && !btn.disabled) return btn;
      }
    } catch (e) {}
    return null;
  }

  function isGeminiActivelyGenerating() {
    try {
      const stopBtn = getStopButton();
      if (stopBtn) return true;

      // Only check shimmer/progress indicators inside active conversation turns or main chat stream
      const chatContainer = document.querySelector('chat-window, .chat-history, main, [role="main"]');
      if (chatContainer) {
        const shimmerEl = chatContainer.querySelector('model-response .shimmer, model-response .loading, model-response mat-progress-bar, model-response mat-progress-spinner, model-response [role="progressbar"], .response-container [role="progressbar"]');
        if (shimmerEl && shimmerEl.offsetParent !== null) return true;
      }

      return false;
    } catch (e) {
      return false;
    }
  }

  function isUserAttachedImage(img) {
    if (!img) return false;
    // STRICT FILTER: NEVER grab images inside user query, prompt bubble, attachment containers, or composer
    if (img.closest('user-query, .user-query-container, .user-query, rich-textarea, .attachment, mat-chip, [data-test-id*="user"], .user-message, .input-area, .chat-input-container, form, gem-composer')) {
      return true;
    }
    return false;
  }

  function isModelResponseGenerating(node) {
    if (!node) return false;
    if (getStopButton()) return true;
    const progress = node.querySelector('.loading, .shimmer, mat-progress-bar, mat-progress-spinner, .progress-bar, [role="progressbar"]');
    if (progress && progress.offsetParent !== null) {
      return true;
    }
    return false;
  }

  let activeRunningJobId = null;
  let activeCancelHandler = null;

  // Capture phase listener to detect direct user clicks on Stop response button in Gemini Web
  document.addEventListener('click', (event) => {
    if (!activeRunningJobId || typeof activeCancelHandler !== 'function') return;
    if (!event.isTrusted) return;
    if (isStopButtonElement(event.target)) {
      console.log(`[MythicFrame BEI] Detected user click on Stop button in Gemini Web! Job: ${activeRunningJobId}`);
      activeCancelHandler('User clicked Stop response button in Gemini Web');
    }
  }, true);

  function getComposerElement() {
    for (const sel of COMPOSER_SELECTORS) {
      try {
        const el = document.querySelector(sel);
        if (el && el.offsetParent !== null) return el;
      } catch (e) {}
    }
    return null;
  }

  async function waitForComposer(timeoutMs = 15000) {
    let composer = getComposerElement();
    if (composer) return composer;
    const interval = 300;
    const maxTries = Math.ceil(timeoutMs / interval);
    for (let i = 0; i < maxTries; i++) {
      await new Promise(r => setTimeout(r, interval));
      autoDismissConsentDialogs();
      composer = getComposerElement();
      if (composer) return composer;
    }
    return null;
  }

  function getSendButton() {
    for (const sel of SEND_BUTTON_SELECTORS) {
      try {
        const el = document.querySelector(sel);
        if (el && !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true') {
          return el;
        }
      } catch (e) {}
    }
    // Deep fallback: scan all buttons in the input area for send icon or aria-label
    try {
      const container = document.querySelector('.bottom-container, .input-area, .chat-input-container, rich-textarea')?.parentElement || document.body;
      const candidates = Array.from(container.querySelectorAll('button:not([disabled])'));
      for (const btn of candidates) {
        if (btn.getAttribute('aria-disabled') === 'true') continue;
        const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
        const text = (btn.textContent || '').trim().toLowerCase();
        const html = btn.innerHTML.toLowerCase();
        const isSendWord = aria.includes('send') || aria.includes('submit') || aria.includes('отправить') || aria.includes('Ø¥Ø±Ø³Ø§Ù„') ||
                           text.includes('send') || text.includes('submit') || text.includes('отправить') || text.includes('Ø¥Ø±Ø³Ø§Ù„');
        const hasSendIcon = html.includes('send') || html.includes('arrow_forward') || html.includes('arrow_upward') ||
                            btn.querySelector('mat-icon[fonticon*="send"], [data-mat-icon-name*="send"], svg path');
        if (isSendWord || hasSendIcon) {
          if (!aria.includes('mic') && !aria.includes('voice') && !aria.includes('audio') && 
              !aria.includes('ØµÙˆØª') && !aria.includes('Ø£Ø¯ÙˆØ§Øª') && !aria.includes('tools') && 
              !aria.includes('add') && !aria.includes('Ø¥Ø¶Ø§ÙØ©') && !aria.includes('file') && !aria.includes('upload')) {
            return btn;
          }
        }
      }
    } catch (e) {}
    return null;
  }

  function setComposerText(composer, text) {
    if (!composer) return false;
    try {
      composer.focus();

      // Method A: Native execCommand 'insertText' onto selected node contents
      // This is the cleanest way in Chromium for Angular contenteditable rich-textarea
      // because it emits native BeforeInput and Input events that Angular listens to!
      try {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(composer);
        selection.removeAllRanges();
        selection.addRange(range);
        const success = document.execCommand('insertText', false, text);
        const currentLen = (composer.innerText || composer.textContent || '').trim().length;
        if (success && currentLen > 0) {
          composer.dispatchEvent(new Event('input', { bubbles: true }));
          composer.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }
      } catch (e) {}

      // Method B: Contenteditable paragraph replacement + synthetic InputEvents
      if (composer.tagName && composer.tagName.toLowerCase() === 'textarea') {
        composer.value = text;
        composer.dispatchEvent(new Event('input', { bubbles: true }));
        composer.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        composer.innerHTML = '';
        const lines = text.split('\n');
        for (const line of lines) {
          const p = document.createElement('p');
          p.textContent = line || '\u00A0';
          composer.appendChild(p);
        }
        try {
          composer.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
        } catch (e) {}
        try {
          composer.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
        } catch (e) {}
        composer.dispatchEvent(new Event('input', { bubbles: true }));
        composer.dispatchEvent(new Event('change', { bubbles: true }));
      }

      return (composer.innerText || composer.textContent || composer.value || '').trim().length > 0;
    } catch (err) {
      console.warn('[MythicFrame BEI] setComposerText error:', err);
      return false;
    }
  }

  function isCreateImageTagActive() {
    try {
      // 1. Direct check for custom injected tag
      if (document.querySelector('#custom-create-image-tag')) return true;

      // 2. Native Google Angular chips and tool buttons
      const candidates = Array.from(document.querySelectorAll(
        'mat-chip, mat-chip-row, [role="button"], [class*="tag"], [class*="chip"], [data-tool-id*="image" i], [aria-label*="Create image" i], [aria-label*="Remove Create image" i], .tool-chip, [data-test-id*="tool"]'
      ));
      return candidates.some(c => {
        // Exclude elements inside open or closed popup menus
        if (c.closest('[role="menu"], .cdk-overlay-pane, mat-menu, gem-menu')) return false;

        const text = (c.textContent || '').trim().toLowerCase();
        const aria = (c.getAttribute('aria-label') || '').toLowerCase();

        // Must be inside or near composer / input container or bottom container
        const isNearComposer = c.closest('.input-area, .chat-input-container, .bottom-container, rich-textarea, form, main');
        if (!isNearComposer && !aria.includes('create image')) return false;

        return text.includes('create image') || text === 'image' || text === 'imagen' ||
               aria.includes('create image') || aria.includes('remove create image') ||
               aria === 'close images' || aria.includes('close images');
      });
    } catch (e) {
      return false;
    }
  }

  function injectCustomCreateImageTag() {
    try {
      if (document.querySelector('#custom-create-image-tag')) return true;

      const inputContainer = document.querySelector('.text-input-field') || 
                             document.querySelector('.input-area') || 
                             document.querySelector('.chat-input-container') ||
                             document.querySelector('rich-textarea')?.parentElement;
      if (!inputContainer) {
        console.warn('[MythicFrame BEI] Chat input area not found for visual tag injection');
        return false;
      }

      // Create tag wrapper
      const tag = document.createElement('div');
      tag.id = 'custom-create-image-tag';
      tag.style.cssText = `
        display: inline-flex;
        align-items: center;
        gap: 6px;
        background-color: var(--lumi-sys-color--surface-dim, #282a2d);
        color: var(--lumi-sys-color--on-surface, #e3e3e3);
        border: 1px solid rgba(255, 255, 255, 0.12);
        padding: 4px 10px 4px 10px;
        border-radius: 16px;
        font-family: Google Sans, Roboto, sans-serif;
        font-size: 13px;
        font-weight: 500;
        margin: 8px 12px 4px 12px;
        width: fit-content;
        user-select: none;
      `;

      tag.innerHTML = `
        <span style="font-family:'Luminous Symbols', 'Material Symbols Outlined'; font-size:16px;">brush</span>
        <span>Create image</span>
        <span style="cursor: pointer; margin-left: 4px; opacity: 0.7; font-size: 14px;" title="Remove" onclick="this.parentElement.remove()">âœ•</span>
      `;

      // Insert above the text input
      inputContainer.prepend(tag);
      console.log('âœ… [MythicFrame BEI] Visual "Create image" tag injected into chat input.');
      return true;
    } catch (err) {
      console.warn('[MythicFrame BEI] Error injecting custom tag:', err);
      return false;
    }
  }

  function ensureTextMessageMode() {
    try {
      const customTag = document.querySelector('#custom-create-image-tag');
      if (customTag) customTag.remove();

      // Also remove any native tool chips if present
      const toolChips = document.querySelectorAll('[aria-label*="Remove Create image" i], mat-chip:has([aria-label*="Create image" i])');
      for (const c of toolChips) {
        const btn = c.querySelector('button') || c;
        try { btn.click(); } catch (e) {}
      }
    } catch (e) {}
  }

  async function selectNativeAspectRatio(targetRatio = '1:1') {
    if (!targetRatio) return;
    try {
      const normalizedRatio = String(targetRatio).trim();
      console.log(`[MythicFrame BEI] Selecting native aspect ratio: ${normalizedRatio}...`);

      // 1. Locate Aspect ratio button under/around composer
      // Only inside the composer card. Searching the whole page clicked a sidebar chat titled
      // "Generate 8 separate images. Aspect Ratio/Size ..." and moved the job into that old chat.
      const arBox = getComposerBox();
      if (!arBox) return;
      const candidates = Array.from(arBox.querySelectorAll(
        "button, [role='button'], .aspect-ratio-button, [aria-label*='Aspect ratio' i], [mattooltip*='Aspect ratio' i]"
      ));
      
      const arBtn = candidates.find(b => {
        if (b.closest('[role="menu"], .cdk-overlay-pane')) return false;
        if (isInsideNavigationOrSidebar(b) || b.closest('a[href*="/app/"]')) return false;
        const text = (b.textContent || '').trim().toLowerCase();
        const aria = [b.getAttribute('aria-label'), b.getAttribute('mattooltip'), b.getAttribute('data-tooltip'), b.getAttribute('title')].filter(Boolean).join(' ').toLowerCase();
        return text.includes('aspect ratio') || aria.includes('aspect ratio') ||
               text === '1:1' || text === '16:9' || text === '9:16' || text === '4:3' || text === '3:4';
      });

      if (!arBtn) {
        console.log('[MythicFrame BEI] Native Aspect ratio button not found yet.');
        return;
      }

      // Check if button text already matches target ratio
      const currentText = (arBtn.textContent || '').trim();
      if (currentText === normalizedRatio || currentText.includes(normalizedRatio)) {
        console.log(`[MythicFrame BEI] Aspect ratio already set to ${normalizedRatio}.`);
        return;
      }

      // 2. Click button to open the popup menu
      arBtn.click();
      await new Promise(r => setTimeout(r, 250));

      // 3. Find matching option in the opened menu (1:1, 9:16, 3:4, 4:3, 16:9)
      const menuOptions = Array.from(document.querySelectorAll(
        ".cdk-overlay-pane [role='menuitem'], .cdk-overlay-pane button, [role='menu'] [role='menuitem'], [role='menu'] button"
      ));

      const matchOption = menuOptions.find(opt => {
        const txt = (opt.textContent || '').trim();
        return txt === normalizedRatio || txt.includes(normalizedRatio);
      });

      if (matchOption) {
        matchOption.click();
        console.log(`âœ… [MythicFrame BEI] Successfully selected native aspect ratio: ${normalizedRatio}`);
        await new Promise(r => setTimeout(r, 200));
      } else {
        console.warn(`[MythicFrame BEI] Option for aspect ratio ${normalizedRatio} not found in menu.`);
      }

      // Dismiss stray open overlay if still open
      const remainingOverlay = document.querySelector('.cdk-overlay-backdrop');
      if (remainingOverlay) {
        remainingOverlay.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      }
    } catch (err) {
      console.warn('[MythicFrame BEI] selectNativeAspectRatio notice:', err);
    }
  }

  async function selectNativeModelQuality(targetQuality = 'auto') {
    if (!targetQuality) return;
    try {
      const q = String(targetQuality).trim().toLowerCase();
      if (q === 'auto' || q === 'default') return;
      console.log(`[MythicFrame BEI] Selecting native model quality / thinking depth: ${q}...`);

      // 1. Locate Model / Thinking depth button under/around composer or navigation
      // Only inside the composer card: a sidebar chat named e.g. "... model sheet" matched 'model'.
      const mBox = getComposerBox();
      if (!mBox) return;
      const candidates = Array.from(mBox.querySelectorAll(
        "button, [role='button'], .model-selector, [aria-label*='model' i], [aria-label*='thinking' i], [aria-label*='depth' i], [mattooltip*='model' i], [mattooltip*='thinking' i]"
      ));

      const modelBtn = candidates.find(b => {
        if (b.closest('[role="menu"], .cdk-overlay-pane')) return false;
        if (isInsideNavigationOrSidebar(b) || b.closest('a[href*="/app/"]')) return false;
        const text = (b.textContent || '').trim().toLowerCase();
        const aria = (b.getAttribute('aria-label') || '').toLowerCase();
        return aria.includes('model') || aria.includes('thinking') || aria.includes('depth') ||
               text.includes('gemini 3') || text.includes('gemini 2') ||
               text === 'helium' || text === 'neon' || text === 'carbon' ||
               text === 'auto' || text === 'low' || text === 'medium' || text === 'high' ||
               text.includes('quick and efficient') || text.includes('balanced depth') || text.includes('extra thorough');
      });

      if (!modelBtn) {
        console.log('[MythicFrame BEI] Native model quality / thinking depth button not found.');
        return;
      }

      // Check if already set to target
      const currentText = (modelBtn.textContent || '').trim().toLowerCase();
      if (
        (q === 'auto' && (currentText.includes('auto') || currentText.includes('gemini 3'))) ||
        (q === 'low' && (currentText.includes('low') || currentText.includes('quick and efficient'))) ||
        (q === 'medium' && (currentText.includes('medium') || currentText.includes('balanced depth'))) ||
        (q === 'high' && (currentText.includes('high') || currentText.includes('extra thorough')))
      ) {
        console.log(`[MythicFrame BEI] Model quality already set to ${q}.`);
        return;
      }

      // 2. Click button to open popup menu
      modelBtn.click();
      await new Promise(r => setTimeout(r, 250));

      // 3. Find matching option in menu
      const menuOptions = Array.from(document.querySelectorAll(
        ".cdk-overlay-pane [role='menuitem'], .cdk-overlay-pane button, [role='menu'] [role='menuitem'], [role='menu'] button, .mat-mdc-menu-item, div[role='option']"
      ));

      const matchOption = menuOptions.find(opt => {
        const txt = (opt.textContent || '').toLowerCase();
        if (q === 'auto' && (txt.includes('auto') || txt.includes('gemini 3'))) return true;
        if (q === 'low' && (txt.includes('low') || txt.includes('quick and efficient'))) return true;
        if (q === 'medium' && (txt.includes('medium') || txt.includes('balanced depth'))) return true;
        if (q === 'high' && (txt.includes('high') || txt.includes('extra thorough'))) return true;
        return txt.includes(q);
      });

      if (matchOption) {
        matchOption.click();
        console.log(`âœ… [MythicFrame BEI] Successfully selected native model quality: ${q}`);
        await new Promise(r => setTimeout(r, 200));
      } else {
        console.warn(`[MythicFrame BEI] Option for model quality "${q}" not found in menu.`);
      }

      // Dismiss overlay if still open
      const remainingOverlay = document.querySelector('.cdk-overlay-backdrop');
      if (remainingOverlay) {
        remainingOverlay.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    } catch (err) {
      console.warn('[MythicFrame BEI] selectNativeModelQuality notice:', err);
    }
  }

  /** Redacted, lightweight UI snapshot (composer, open menu, last reply, sidebar sample) for debugging selectors without guessing. */
  function captureGeminiDomSnapshot(reason = 'manual') {
    try {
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
      const composer = getComposerElement();
      const chain = [];
      for (let n = composer, i = 0; n && i < 8; n = n.parentElement, i++) chain.push(info(n));
      const root = getComposerBox() || composer?.parentElement?.parentElement || document.body;
      const composerButtons = Array.from(root.querySelectorAll('button, [role="button"], mat-chip, mat-chip-row, input[type="file"]')).map(info);
      const overlayItems = Array.from(document.querySelectorAll('.cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="option"], .cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container button')).map(info);
      const lastResp = Array.from(document.querySelectorAll('model-response')).at(-1);
      const respMedia = lastResp ? Array.from(lastResp.querySelectorAll('img, video, canvas, source, generated-video, button, [class*="gif" i], [class*="video" i]')).slice(0, 30).map(info) : [];
      const respCustomTags = lastResp ? Array.from(new Set(Array.from(lastResp.querySelectorAll('*')).map(e => e.tagName.toLowerCase()).filter(t => t.includes('-')))).slice(0, 25) : [];
      const navLink = document.querySelector('nav a[href*="/app/"], [role="navigation"] a[href*="/app/"], bard-sidenav a[href*="/app/"]');
      const sidebarSample = navLink ? { link: info(navLink), parent: info(navLink.parentElement), nav: info(navLink.closest('nav, [role="navigation"], bard-sidenav, mat-sidenav')) } : null;
      return {
        reason,
        capturedAt: new Date().toISOString(),
        url: window.location.pathname.replace(/\/app\/[a-zA-Z0-9_-]+/, '/app/[CHAT_ID]'),
        viewport: { w: window.innerWidth, h: window.innerHeight },
        composerChain: chain,
        composerRoot: info(root),
        composerButtons,
        holdsFiles: composerHoldsFiles(),
        attachments: getAttachmentChips().slice(0, 4).map(c => ({ chip: info(c), scope: info(getChipScope(c)), buttons: Array.from(getChipScope(c).querySelectorAll('button, [role="button"]')).map(info) })),
        overlayItems,
        respCustomTags,
        respMedia,
        sidebarSample
      };
    } catch (e) {
      return { reason, error: e?.message || String(e), url: window.location.pathname };
    }
  }

  function isInsideNavigationOrSidebar(el) {
    if (!el || !el.closest) return false;
    return Boolean(el.closest(
      'nav, [role="navigation"], mat-sidenav, bard-sidenav, side-navigation, .sidenav, .sidebar, .conversations-container, .chat-history, .conversation-list, [data-test-id*="sidenav" i], [data-test-id*="sidebar" i], [data-test-id*="conversation" i], [aria-label*="Main menu" i], [aria-label*="Chat history" i]'
    ));
  }

  // ---- Composer controls (Gemini's image composer: Aspect ratio / Format / Resolution menus, model picker) ----
  const pageJobExtras = new Map(); // jobId -> { resolution, format }

  function controlLabel(el) {
    const icon = el.querySelector('mat-icon');
    const iconName = icon ? (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || icon.textContent || '') : '';
    return [el.getAttribute('aria-label'), el.getAttribute('mattooltip'), el.getAttribute('data-tooltip'), el.getAttribute('title'), el.textContent, iconName]
      .filter(Boolean).join(' | ').replace(/\s+/g, ' ').trim();
  }

  function findComposerControl(re) {
    const box = getComposerBox();
    if (!box) return null;
    return Array.from(box.querySelectorAll("button, [role='button']"))
      .filter(b => !b.closest('[role="menu"], .cdk-overlay-pane') && !isInsideNavigationOrSidebar(b))
      .find(b => re.test(controlLabel(b))) || null;
  }

  async function selectComposerMenuOption(re, target) {
    const c = getComposerElement();
    if (c) { try { c.focus(); c.click(); } catch (e) {} }
    await new Promise(r => setTimeout(r, 150));
    const btn = findComposerControl(re);
    if (!btn || !target) return false;
    const want = String(target).trim().toLowerCase();
    if (controlLabel(btn).toLowerCase().includes(want)) return true;
    btn.click();
    await new Promise(r => setTimeout(r, 300));
    const opts = Array.from(document.querySelectorAll(".cdk-overlay-pane input-companion-item[role='menuitemradio'], .cdk-overlay-pane gem-menu-item[role='menuitem'], .cdk-overlay-pane [role='menuitem'], .cdk-overlay-pane [role='option'], .cdk-overlay-pane [role='menuitemradio'], .cdk-overlay-pane button, [role='menu'] [role='menuitem']"));
    const opt = opts.find(o => {
      const t = (o.textContent || '').trim().toLowerCase();
      const a = (o.getAttribute('aria-label') || '').trim().toLowerCase();
      return t === want || a === want || t.includes(want) || a.includes(want);
    });
    if (opt) { opt.click(); await new Promise(r => setTimeout(r, 250)); }
    const bd = document.querySelector('.cdk-overlay-backdrop');
    if (bd) bd.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return Boolean(opt);
  }

  /** Reads what a composer control currently shows. null = control or value not readable. */
  function readComposerSetting(kind) {
    if (kind === 'aspectRatio') {
      const b = findComposerControl(/aspect ratio|\b(1:1|16:9|9:16|4:3|3:4|2:3|3:2|21:9)\b/i);
      const m = b && controlLabel(b).match(/\b(\d{1,2}:\d{1,2})\b/);
      return m ? m[1] : null;
    }
    if (kind === 'resolution') {
      const b = findComposerControl(/resolution/i);
      const m = b && controlLabel(b).match(/\b(\d{3,4}p|[1-8]k|\d{3,4}\s*[x×]\s*\d{3,4})\b/i);
      return m ? m[1] : null;
    }
    if (kind === 'format') {
      const b = findComposerControl(/\bformat\b/i);
      if (!b) return null;
      const v = controlLabel(b).split('|').map(x => x.trim()).find(x => x && !/^format$/i.test(x));
      return v ? v.replace(/^format:?\s*/i, '') : null;
    }
    if (kind === 'model') {
      const b = findComposerControl(/\b(auto|helium|neon|carbon|everyday help|deeper analysis|gemini \d)\b/i);
      const m = b && controlLabel(b).match(/\b(auto|helium|neon|carbon|gemini [\d.]+\s*\w*)\b/i);
      return m ? m[1] : null;
    }
    return null;
  }

  /**
   * Pre-send checklist, run right before the send click. Hard checks block the send (no quota used):
   * references attached, same chat as the upload, prompt text present, Create image tag on.
   * Settings (aspect ratio, resolution, format, model) are re-applied once when the page shows a
   * different value, and block only when the page still shows a different value.
   */
  async function runPreSendChecklist({ images, refChatPath, promptToSend, aspectRatio, modelQuality, resolution, format, newChat = false }) {
    const items = [];
    const add = (name, ok, expected, seen) => items.push({ name, ok, expected, seen });
    // The chat must not change between the start of the job and send (with or without references).
    add('same_chat_as_start', !refChatPath || window.location.pathname === refChatPath, refChatPath, window.location.pathname);
    if (newChat) add('new_chat_clean', /^(\/u\/\d+)?\/(app|image)\/?$/.test(window.location.pathname) && document.querySelectorAll('user-query').length === 0, 'bare /app or /image, no earlier messages', `${window.location.pathname}, ${document.querySelectorAll('user-query').length} messages`);
    const n = images ? images.length : 0;
    if (n > 0) {
      if (countAttachedImages() > n) await removeDuplicateReferences(n);
      const found = countAttachedImages();
      add('references', found === n, n, found);
      add('same_chat', !refChatPath || window.location.pathname === refChatPath, refChatPath, window.location.pathname);
    }
    const c = getComposerElement();
    if (c) {
      // Gemini hides the Aspect ratio / Format / Resolution toolbar unless the text field is focused.
      try { c.focus(); } catch (e) {}
      await new Promise(r => setTimeout(r, 150));
    }
    const text = normalizeTurnText(c ? (c.innerText || c.value || c.textContent || '') : '');
    add('prompt_text', Boolean(text) && text.includes(normalizeTurnText(promptToSend).slice(0, 60)), 'prompt', text ? `${text.length} chars` : 'empty');
    add('create_image_tag', isCreateImageTagActive(), 'on', isCreateImageTagActive() ? 'on' : 'off');

    const settings = [
      ['aspect_ratio', 'aspectRatio', aspectRatio, async () => selectNativeAspectRatio(aspectRatio)],
      ['resolution', 'resolution', resolution, async () => selectComposerMenuOption(/resolution/i, resolution)],
      ['format', 'format', format, async () => selectComposerMenuOption(/\bformat\b/i, format)],
      ['model', 'model', (modelQuality && !['auto', 'default'].includes(String(modelQuality).toLowerCase())) ? modelQuality : null, async () => selectNativeModelQuality(modelQuality)]
    ];
    for (const [name, kind, want, apply] of settings) {
      if (!want) { add(name, null, 'not requested', readComposerSetting(kind)); continue; }
      const matches = (v) => v != null && String(v).toLowerCase().replace(/\s/g, '').includes(String(want).toLowerCase().replace(/\s/g, ''));
      let seen = readComposerSetting(kind);
      if (seen == null || !matches(seen)) {
        try { await apply(); } catch (e) {}
        await new Promise(r => setTimeout(r, 300));
        seen = readComposerSetting(kind);
      }
      add(name, seen == null ? null : matches(seen), want, seen == null ? 'not readable' : seen);
    }
    // Applying settings takes time: count again, the send click comes right after this.
    const refs = items.find(i => i.name === 'references');
    if (refs) { refs.seen = countAttachedImages(); refs.ok = refs.seen === n; }
    const failed = items.filter(i => i.ok === false);
    const summary = items.map(i => `${i.name}: ${i.ok === true ? 'OK' : i.ok === false ? 'FAIL' : 'unverified'} (want ${i.expected}, page ${i.seen})`).join('; ');
    return { ok: failed.length === 0, items, failed, summary };
  }

  async function ensureCreateImageMode(jobId = null, targetAspectRatio = '1:1') {
    try {
      // 1. Check if native Create image or aspect ratio button is already active
      let nativeActive = isCreateImageTagActive();

      if (!nativeActive) {
        // Try clicking the native "+" / tools button to select "Create image"
        const toolsBtns = Array.from(document.querySelectorAll(
          "button[aria-label*='Tools' i], button[aria-label*='Add' i], button[aria-label*='Upload' i], button[aria-label*='Ø£Ø¯ÙˆØ§Øª' i], button[aria-label*='Ø¥Ø¶Ø§ÙØ©' i], .input-area button, .chat-input-container button"
        ));

        const addBtn = toolsBtns.find(b => {
          if (isInsideNavigationOrSidebar(b)) return false;
          const aria = (b.getAttribute('aria-label') || '').toLowerCase();
          const txt = (b.textContent || '').trim().toLowerCase();
          return aria.includes('add') || aria.includes('tools') ||
                 aria.includes('Ø¥Ø¶Ø§ÙØ©') || aria.includes('Ø£Ø¯ÙˆØ§Øª') || txt === '+';
        });

        if (addBtn) {
          addBtn.click();
          await new Promise(r => setTimeout(r, 250));

          // Find "Create image" in menu - strictly avoid file upload / system dialog triggers!
          const menuItems = Array.from(document.querySelectorAll(".cdk-overlay-pane [role='menuitem'], [role='menu'] button, [role='menu'] [role='menuitem']"));
          const createImgItem = menuItems.find(m => {
            const txt = (m.textContent || '').trim().toLowerCase();
            const aria = (m.getAttribute('aria-label') || '').trim().toLowerCase();
            // Strictly exclude any upload, attach, file, or computer options
            if (txt.includes('upload') || txt.includes('file') || txt.includes('computer') ||
                aria.includes('upload') || aria.includes('file') || aria.includes('computer')) {
              return false;
            }
            if (txt.includes('create image') || txt.includes('generate image') ||
                txt.includes('إنشاء صورة') || aria.includes('create image') || aria.includes('إنشاء صورة')) {
              return true;
            }
            const icon = m.querySelector('[data-icon*="brush"], [data-icon*="palette"], mat-icon[fonticon*="brush"], mat-icon[fonticon*="draw"]');
            return Boolean(icon);
          });

          if (createImgItem) {
            createImgItem.click();
            console.log('[MythicFrame BEI] Native "Create image" tool clicked from menu.');
            await new Promise(r => setTimeout(r, 400));
            nativeActive = true;
          }
        }
      }

      // 2. Select native aspect ratio if available
      if (targetAspectRatio) {
        try {
          await Promise.race([
            selectNativeAspectRatio(targetAspectRatio),
            new Promise(r => setTimeout(r, 2000))
          ]);
        } catch (e) {}
      }

      // 3. Fallback: visual tag injection if native menu was not reachable
      if (!nativeActive && !isCreateImageTagActive()) {
        const ok = injectCustomCreateImageTag();
        if (ok && jobId) reportProgress(jobId, 'create_image_mode', '"Create image" visual tag active.');
      }

      return true;
    } catch (e) {
      console.debug('[MythicFrame BEI] ensureCreateImageMode notice:', e);
    }
    return isCreateImageTagActive();
  }

  function dismissImageLightbox() {
    try {
      // Detect if Gemini opened an image in full-screen / lightbox view
      const lightboxSelectors = [
        'mat-dialog-container:has(img)',
        '[role="dialog"]:has(img)',
        '.lightbox-container',
        '.full-size-preview',
        'div[aria-label*="image preview" i]',
        'div[aria-label*="full screen" i]',
        '.cdk-overlay-pane:has(img.preview-image)'
      ];
      const lightbox = document.querySelector(lightboxSelectors.join(', '));
      if (lightbox) {
        console.log('[MythicFrame BEI] Detected full-screen image lightbox overlay. Dismissing...');
        const closeBtn = lightbox.querySelector('button[aria-label*="close" i], button[aria-label*="dismiss" i], button:has(mat-icon[fonticon*="close"]), button.close-button') ||
                         document.querySelector('.cdk-overlay-container button[aria-label*="close" i]');
        if (closeBtn) {
          closeBtn.click();
        }
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
        return true;
      }
    } catch (e) {}
    return false;
  }

  function clearComposer() {
    try {
      // 0. Ensure no rogue full-screen image lightbox is active
      dismissImageLightbox();

      // 1. Remove attachment preview chips (protecting any active 'Create image' tool tag!)
      // CRITICAL GUARD: NEVER click image thumbnail or preview buttons! They trigger full-screen lightbox!
      const isDangerousPreviewButton = (btn) => {
        if (!btn) return false;
        const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
        const title = (btn.getAttribute('title') || '').toLowerCase();
        const cls = (btn.className || '').toString().toLowerCase();
        return aria.includes('view') || aria.includes('preview') || aria.includes('full') ||
               aria.includes('expand') || aria.includes('zoom') || aria.includes('open') ||
               title.includes('view') || title.includes('preview') || title.includes('full') ||
               cls.includes('thumbnail') || cls.includes('preview') || cls.includes('image-btn') ||
               btn.querySelector('img') !== null;
      };

      const isGenuineRemoveButton = (btn) => {
        if (!btn || isDangerousPreviewButton(btn)) return false;
        const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
        const title = (btn.getAttribute('title') || '').toLowerCase();
        const text = (btn.textContent || '').trim().toLowerCase();
        const iconName = (btn.querySelector('mat-icon')?.textContent || btn.querySelector('mat-icon')?.getAttribute('fonticon') || '').trim().toLowerCase();
        return aria.includes('remove') || aria.includes('delete') || aria.includes('clear') || aria.includes('dismiss') ||
               title.includes('remove') || title.includes('delete') || title.includes('clear') ||
               text === 'close' || text === 'clear' || iconName === 'close' || iconName === 'clear';
      };

      // Only buttons inside the input box: a document-wide "Remove/Delete/Dismiss" sweep could hit the
      // sidebar or chat history.
      const composerBox = getComposerBox();
      const inBox = (el) => Boolean(composerBox && composerBox.contains(el) && !isInsideNavigationOrSidebar(el) && !el.closest('model-response, user-query'));
      const closeButtons = Array.from(document.querySelectorAll(
        "button[aria-label*='Remove' i], button[aria-label*='Clear' i], button[aria-label*='Delete' i], [aria-label*='remove attachment' i], [aria-label*='remove file' i], button.delete-button, button.close-button, [aria-label*='dismiss' i]"
      )).filter(btn => {
        if (!inBox(btn)) return false;
        if (!isGenuineRemoveButton(btn)) return false;
        const chipText = (btn.closest('mat-chip, mat-chip-row, [class*="chip"]') || {}).textContent || '';
        // NEVER dismiss the "Create image" tool tag!
        if (chipText.toLowerCase().includes('create image') || btn.closest('#custom-create-image-tag')) {
          return false;
        }
        return true;
      });

      for (const btn of closeButtons) {
        try {
          if (btn.tagName && btn.tagName.toLowerCase() === 'mat-icon' && btn.parentElement) {
            btn.parentElement.click();
          } else {
            btn.click();
          }
        } catch (e) {}
      }

      // Also trigger ONLY genuine remove buttons inside attachment cards
      const chips = Array.from(document.querySelectorAll(
        "[data-test-id*='attachment'], [data-test-id*='file'], .attachment-card, [class*='uploader-preview'], [class*='file-preview']"
      )).filter(inBox);
      for (const chip of chips) {
        const chipContent = (chip.textContent || '').toLowerCase();
        if (chipContent.includes('create image')) continue;
        const btns = Array.from(chip.querySelectorAll('button, [role="button"]'));
        for (const btn of btns) {
          if (isGenuineRemoveButton(btn)) {
            try { btn.click(); } catch (e) {}
          }
        }
      }

      dismissImageLightbox();

      // 2. Clear all file inputs and reset their state
      const fileInputs = document.querySelectorAll("input[type='file']");
      for (const input of fileInputs) {
        try {
          input.value = '';
          input.dispatchEvent(new Event('change', { bubbles: true }));
          input.dispatchEvent(new Event('input', { bubbles: true }));
        } catch (e) {}
      }

      // 3. Clear composer text
      const composer = getComposerElement();
      if (composer) {
        composer.focus();
        if (composer.tagName.toLowerCase() === 'textarea') {
          composer.value = '';
          composer.dispatchEvent(new Event('input', { bubbles: true }));
          composer.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          composer.innerHTML = '';
          composer.textContent = '';
          const p = document.createElement('p');
          composer.appendChild(p);
          composer.dispatchEvent(new Event('input', { bubbles: true }));
          composer.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      console.log('[MythicFrame BEI] Gemini composer wiped clean.');
    } catch (e) {
      console.warn('[MythicFrame BEI] Error clearing composer:', e);
    }
  }

  function reportProgress(jobId, step, detail) {
    if (!jobId) return;
    try {
      detail = `${detail} [${window.location.pathname}]`;
      console.log(`[MythicFrame BEI Progress] [${step}] ${detail}`);
      chrome.runtime.sendMessage({
        type: 'GENERATION_PROGRESS',
        data: {
          jobId,
          step,
          detail,
          timestamp: Date.now()
        }
      });
    } catch (e) {}
  }

  function clearOldAttachments() {
    try {
      dismissImageLightbox();
      const composer = getComposerElement();
      const inputContainer = composer ? (composer.closest('.bottom-container, .input-area, .chat-input-container, form, main') || document.body) : document.body;
      const removeButtons = Array.from(inputContainer.querySelectorAll(
        'button[aria-label*="Remove" i], button[aria-label*="Clear" i], button[aria-label*="Delete" i], [aria-label*="remove attachment" i], [aria-label*="remove file" i], [aria-label*="remove image" i]'
      )).filter(el => {
        if (el.closest('header, nav, [role="navigation"]')) return false;
        if (el.querySelector('img')) return false;
        const aria = (el.getAttribute('aria-label') || '').toLowerCase();
        if (aria.includes('view') || aria.includes('preview') || aria.includes('expand') || aria.includes('full')) return false;
        return true;
      });
      for (const btn of removeButtons) {
        try { btn.click(); } catch (e) {}
      }
      dismissImageLightbox();
    } catch (e) {}
  }

  function autoDismissConsentDialogs() {
    try {
      dismissImageLightbox();
      // 1. Check all modals and overlay panes
      const dialogs = document.querySelectorAll(
        '[role="dialog"], [role="alertdialog"], mat-dialog-container, .cdk-overlay-pane, div.modal, .tos-dialog, mat-bottom-sheet-container, .banner, [class*="consent"], [class*="dialog"]'
      );
      for (const dialog of dialogs) {
        const buttons = Array.from(dialog.querySelectorAll('button, [role="button"], a.button'));
        for (const btn of buttons) {
          if (isInsideNavigationOrSidebar(btn)) continue;
          const text = (btn.textContent || '').trim().toLowerCase();
          const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
          if (
            text.includes('agree') || text.includes('got it') || text.includes('accept') ||
            text.includes('understand') || text.includes('continue') || text.includes('confirm') ||
            text.includes('allow') || text.includes('acknowledge') || text === 'ok' || text === 'yes' ||
            aria.includes('agree') || aria.includes('accept') || aria.includes('got it') || aria.includes('confirm')
          ) {
            console.log('[MythicFrame BEI] Auto-clicked consent/terms dialog button:', text || aria);
            btn.click();
            return true;
          }
        }
      }

      // 2. Global search for any visible consent/agreement button
      const allButtons = Array.from(document.querySelectorAll('button, [role="button"]'));
      for (const btn of allButtons) {
        if (btn.offsetParent === null || isInsideNavigationOrSidebar(btn)) continue;
        const text = (btn.textContent || '').trim().toLowerCase();
        const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
        if (
          text === 'i agree' || text === 'agree' || text === 'got it' || text === 'accept' ||
          text === 'i understand' || text === 'understand' || text === 'confirm' ||
          aria === 'i agree' || aria === 'agree' || aria === 'got it' || aria === 'accept'
        ) {
          console.log('[MythicFrame BEI] Auto-clicked global consent button:', text || aria);
          btn.click();
          return true;
        }
      }
    } catch (e) {}
    return false;
  }

  function findGeminiFileInput() {
    const composer = getComposerElement();
    const candidateContainers = [
      composer?.closest('rich-textarea')?.parentElement,
      composer?.closest('.input-area'),
      composer?.closest('.chat-input-container'),
      composer?.closest('.bottom-container'),
      composer?.closest('form'),
      document.querySelector('.input-area'),
      document.querySelector('.chat-input-container'),
      document.querySelector('.bottom-container'),
      document.querySelector('main')
    ].filter(Boolean);

    for (const container of candidateContainers) {
      const inputs = container.querySelectorAll("input[type='file']");
      for (const input of inputs) {
        if (!input.closest('header, nav, [role="navigation"], bard-user-menu, .gb_d, [href*="myaccount.google.com"], [aria-label*="Google Account" i]')) {
          return input;
        }
      }
    }

    const allInputs = Array.from(document.querySelectorAll("input[type='file']"));
    for (const input of allInputs) {
      if (input.closest('header, nav, [role="navigation"], bard-user-menu, .gb_d, [href*="myaccount.google.com"], [aria-label*="Google Account" i]')) {
        continue;
      }
      return input;
    }
    return null;
  }

  async function waitForAttachmentUploadComplete(expectedCount = 1, maxWaitMs = 10000, jobId = null) {
    const startTime = Date.now();
    let consecutiveReadyChecks = 0;
    let errorStartTime = null;
    let lastProgressTime = Date.now();
    let lastProgressPing = Date.now();

    console.log(`[MythicFrame BEI] Waiting up to ${Math.round(maxWaitMs / 1000)}s for ${expectedCount} reference image(s) to finish uploading...`);
    if (jobId) reportProgress(jobId, 'verifying_upload', `Verifying reference image upload in Gemini Web...`);

    while (true) {
      autoDismissConsentDialogs();
      await new Promise(r => setTimeout(r, 400));

      const now = Date.now();
      const elapsed = now - startTime;

      if (jobId && cancelledInPage.has(jobId)) return false;

      const composer = getComposerElement();
      const inputContainer = composer ? (composer.closest('.bottom-container, .input-area, .chat-input-container, form, main') || composer.parentElement || document.body) : document.body;

      // 1. Look for attachment preview chips inside the input area
      const chips = Array.from(inputContainer.querySelectorAll(
        '[data-test-id*="attachment"], [data-test-id*="file"], mat-chip, mat-chip-row, .attachment-card, [class*="attachment"], [class*="uploader-preview"], [class*="file-preview"], [class*="image-preview"], [class*="thumbnail-wrapper"], [class*="media-preview"], [class*="preview-item"], xap-file-preview, xap-media-preview'
      )).filter(el => !el.closest('header, nav, [role="navigation"]'));

      // 2. Check for active upload progress indicators ONLY within attachment chips or inputContainer
      // Exclude global page loaders, mic buttons, user avatars, headers, and navigation
      const progressIndicators = Array.from(inputContainer.querySelectorAll(
        'mat-progress-spinner, mat-spinner, mat-progress-bar, [role="progressbar"], .upload-progress, .uploading-spinner'
      )).filter(el => {
        if (el.closest('header, nav, [role="navigation"], bard-user-menu, .gb_d, speech-recognition, button[aria-label*="microphone" i]')) return false;
        return el.offsetParent !== null;
      });

      const isUploading = progressIndicators.length > 0;
      if (isUploading) {
        lastProgressTime = now;
        // Heartbeat only while an upload is visibly running, so the stall watchdog can still help a hidden tab.
        if (jobId && (now - lastProgressPing > 3000)) {
          lastProgressPing = now;
          reportProgress(jobId, 'uploading_references', `Transmitting reference image to Google media servers (${Math.round(elapsed / 1000)}s)...`);
        }
      }

      // 3. Check for error indicators in chips and retry if possible
      let hasError = false;
      for (const chip of chips) {
        const text = (chip.innerText || chip.textContent || '').toLowerCase();
        const hasErrorIcon = Boolean(chip.querySelector(
          'mat-icon[fonticon*="error"], mat-icon[fonticon*="warning"], mat-icon[fonticon*="report"], mat-icon[fonticon*="priority_high"], [aria-label*="error" i], [aria-label*="failed" i], svg[class*="error"], .error-badge, .error-icon'
        ));
        const hasErrorClass = chip.classList && (chip.classList.contains('error') || chip.classList.contains('failed') || chip.classList.contains('has-error'));
        if (hasErrorIcon || hasErrorClass || text.includes('failed') || text.includes('error') || text.includes('could not')) {
          hasError = true;
          const retryBtn = chip.querySelector('button[aria-label*="retry" i], button[title*="retry" i]');
          if (retryBtn) {
            console.log('[MythicFrame BEI] Retrying failed attachment in chip...');
            retryBtn.click();
          }
        }
      }

      if (hasError) {
        if (!errorStartTime) errorStartTime = now;
        if (now - errorStartTime > 15000) {
          console.warn('[MythicFrame BEI] Reference attachment upload rejected by Google Scotty. Aborting before timeout.');
          return false;
        }
      } else {
        errorStartTime = null;
      }

      // 4. Count loaded thumbnail images
      let thumbnailsReady = 0;
      for (const chip of chips) {
        const img = chip.querySelector('img');
        if (img && img.complete && (img.naturalWidth > 10 || (img.src || '').startsWith('blob:') || (img.src || '').startsWith('data:') || (img.src || '').includes('googleusercontent.com'))) {
          thumbnailsReady++;
        }
      }

      const composerImgs = Array.from(inputContainer.querySelectorAll('img')).filter(img => {
        if (img.closest('header, nav, [role="navigation"], bard-user-menu, .gb_d, button[aria-label*="account" i]')) return false;
        return img.complete && (img.naturalWidth > 10 || (img.src || '').startsWith('blob:') || (img.src || '').startsWith('data:') || (img.src || '').includes('googleusercontent.com'));
      });
      if (composerImgs.length > thumbnailsReady) {
        thumbnailsReady = composerImgs.length;
      }

      const attachedCount = countAttachedImages();
      const hasIndicators = attachedCount >= expectedCount;

      // 5. Send button status check: If Send button is enabled, Gemini client-side validation confirms upload is complete!
      const sendBtn = getSendButton();
      const isSendActive = sendBtn !== null;

      // Ready when:
      // Strictly require genuine attachment indicators (chips or thumbnails) before declaring upload complete!
      // NEVER declare ready based on isSendActive alone, which was enabling submission with 0 attachments.
      const isReadyState = (!isUploading && !hasError && elapsed >= 1000 && hasIndicators);

      if (isReadyState) {
        consecutiveReadyChecks++;
        if (consecutiveReadyChecks >= 2) {
          console.log(`[MythicFrame BEI] Reference image upload verified complete in ${elapsed}ms (${attachedCount} attached, ${thumbnailsReady} thumbnail(s), sendActive: ${isSendActive})`);
          if (jobId) reportProgress(jobId, 'references_uploaded', `References attached (${attachedCount}/${expectedCount}) in ${elapsed}ms.`);
          await new Promise(r => setTimeout(r, 400));
          return true;
        }
      } else {
        consecutiveReadyChecks = 0;
      }

      // Dynamic Timeout Evaluation:
      const timeSinceLastProgress = now - lastProgressTime;
      if (elapsed > maxWaitMs && !isUploading && timeSinceLastProgress > 20000) {
        console.warn(`[MythicFrame BEI] Attachment upload wait reached timeout (${elapsed}ms, stalled for ${timeSinceLastProgress}ms).`);
        return false;
      }
      if (elapsed > 900000) {
        console.warn(`[MythicFrame BEI] Attachment upload reached absolute 15-minute safety ceiling.`);
        return false;
      }
    }
  }

  async function attachReferenceImages(images, composer, jobId = null, maxUploadWaitMs = 600000) {
    if (!images || images.length === 0) return true;
    try {
      dismissImageLightbox();
      if (!(await clearAttachmentsConfirmed())) {
        console.warn('[MythicFrame BEI] Old attachments could not be removed; not uploading on top of them.');
        return false;
      }
      const heldBefore = composerHoldsFiles();
      autoDismissConsentDialogs();

      if (jobId) reportProgress(jobId, 'uploading_references', `Uploading reference image(s) (1/${images.length})...`);

      const files = [];
      images.forEach((img, idx) => {
        const url = typeof img === 'string' ? img : img.url;
        if (url && url.startsWith('data:image/')) {
          const arr = url.split(',');
          const mime = arr[0].match(/:(.*?);/)?.[1] || 'image/png';
          const bstr = atob(arr[1]);
          let n = bstr.length;
          const u8arr = new Uint8Array(n);
          while (n--) {
            u8arr[n] = bstr.charCodeAt(n);
          }
          let ext = 'png';
          if (mime.includes('jpeg') || mime.includes('jpg')) ext = 'jpg';
          else if (mime.includes('webp')) ext = 'webp';
          else if (mime.includes('gif')) ext = 'gif';
          const filename = `reference_${idx + 1}.${ext}`;
          files.push(new File([u8arr], filename, { type: mime, lastModified: Date.now() }));
        }
      });

      if (files.length === 0) return true;

      const dt = new DataTransfer();
      files.forEach(f => dt.items.add(f));

      // Step 1: Ensure file input exists or trigger Add/Upload menu to mount it
      await new Promise(r => setTimeout(r, 400));
      autoDismissConsentDialogs();

      // Suppress accidental native file picker click dialogs while attaching images
      try { window.postMessage({ source: 'MYTHIC_BEI_CONTENT', type: 'ARM_SUPPRESS_FILE_PICKER' }, '*'); } catch (e) {}
      const origFileInputClick = HTMLInputElement.prototype.click;
      let hookSuppressed = true;
      let capturedFileInput = null;
      HTMLInputElement.prototype.click = function () {
        if (hookSuppressed && this.type === 'file') {
          console.log('[MythicFrame BEI] Suppressed native file picker click dialog and captured file input reference.');
          capturedFileInput = this;
          return;
        }
        return origFileInputClick.apply(this, arguments);
      };

      try {
        let fileInput = findGeminiFileInput();
        if (!fileInput) {
          const attachBtns = Array.from(document.querySelectorAll(
            "button[aria-label*='Add files' i], button[aria-label*='Add image' i], button[aria-label*='Upload image' i], button[aria-label*='Upload files' i], button[aria-label*='Upload file' i], button[aria-label*='Upload' i], button.uploader-button, [data-test-id*='upload-button'], [data-test-id*='add-file'], button[mattooltip*='Upload' i], button[mattooltip*='Add files' i]"
          )).filter(b => !b.closest('header, nav, [role="navigation"], [aria-label*="Google Account" i]'));

          for (const btn of attachBtns) {
            try {
              btn.click();
              await new Promise(r => setTimeout(r, 300));
              
              // Find and click the 'Upload' or 'Files' menu item to trigger input mount / click
              const menuItems = Array.from(document.querySelectorAll(
                ".cdk-overlay-pane [role='menuitem'], [role='menu'] button, [role='menu'] [role='menuitem'], mat-dialog-container button, .mat-mdc-menu-item"
              ));
              const uploadItem = menuItems.find(m => {
                const txt = (m.textContent || '').toLowerCase();
                const aria = (m.getAttribute('aria-label') || '').toLowerCase();
                return txt.includes('upload') || txt.includes('file') || txt.includes('computer') ||
                       aria.includes('upload') || aria.includes('file') || aria.includes('computer');
              });

              if (uploadItem) {
                uploadItem.click();
                await new Promise(r => setTimeout(r, 300));
              }

              // Dismiss menu
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
              break;
            } catch (e) {}
          }

          fileInput = capturedFileInput || findGeminiFileInput();
        } else if (capturedFileInput) {
          fileInput = capturedFileInput;
        }

        // Step 2: Assign files directly to fileInput
        if (fileInput) {
          try {
            fileInput.files = dt.files;
            fileInput.dispatchEvent(new Event('input', { bubbles: true }));
            fileInput.dispatchEvent(new Event('change', { bubbles: true }));
            console.log('[MythicFrame BEI] Attached references via scoped file input.');
          } catch (e) {
            console.debug('[MythicFrame BEI] File input assignment notice:', e);
          }
        }
      } finally {
        setTimeout(() => {
          hookSuppressed = false;
          HTMLInputElement.prototype.click = origFileInputClick;
          try { window.postMessage({ source: 'MYTHIC_BEI_CONTENT', type: 'DISARM_SUPPRESS_FILE_PICKER' }, '*'); } catch (e) {}
        }, 4000);
      }

      // One upload method at a time: the next one runs only when Gemini shows no sign of the files.
      // (Three slow thumbnails used to trigger drop and paste as well, which attached every image again.)
      const uploadStarted = async (ms) => {
        for (const end = Date.now() + ms; Date.now() < end;) {
          if (countAttachedImages() > 0 || (!heldBefore && composerHoldsFiles())) return true;
          await new Promise(r => setTimeout(r, 200));
        }
        return false;
      };

      let started = await uploadStarted(8000);

      // Step 3: HTML5 Drag & Drop, only if the file input did nothing
      if (!started) {
        console.log('[MythicFrame BEI] File input did not attach chips. Attempting Drag & Drop fallback...');
        const dropTarget = composer.closest('rich-textarea') || composer.closest('.input-area') || composer;
        try {
          dropTarget.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
          dropTarget.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
          dropTarget.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
        } catch (e) {}
        started = await uploadStarted(6000);
      }

      // Step 4: Clipboard paste, only if Drag & Drop did nothing either
      if (!started) {
        console.log('[MythicFrame BEI] Drag & Drop did not attach chips. Attempting Clipboard paste fallback...');
        try {
          composer.focus();
          composer.dispatchEvent(new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt
          }));
        } catch (e) {}
      }

      console.log(`[MythicFrame BEI] Dispatched ${files.length} reference image(s) to Gemini. Monitoring upload...`);
      const uploadOk = await waitForAttachmentUploadComplete(files.length, 10000, jobId);
      return uploadOk;
    } catch (e) {
      console.warn('[MythicFrame BEI] Error attaching reference images to Gemini:', e);
      return false;
    }
  }

  /** The input box only: never main, the sidebar or chat history (those made counts like 22/1). */
  function getComposerBox() {
    const composer = getComposerElement();
    if (!composer) return null;
    // Walk up from the input while the parent holds no chat history and no sidebar. The result is the
    // whole composer card: attachment strip, text field, tool chips, Aspect ratio / Format / Resolution
    // row and the model picker. (A fixed selector stopped at the text field: reference count 0/1.)
    const forbidden = 'model-response, user-query, nav, [role="navigation"], mat-sidenav, bard-sidenav, side-navigation, .conversations-container, .chat-history';
    let el = composer;
    while (el.parentElement && el.parentElement !== document.body && el.parentElement !== document.documentElement) {
      const p = el.parentElement;
      if (p.matches(forbidden) || p.querySelector(forbidden)) break;
      el = p;
    }
    return el;
  }

  /** The attached references in the input box, one element per image, in page order. Every count uses this. */
  function getAttachmentChips() {
    const box = getComposerBox();
    if (!box) return [];
    const composer = getComposerElement();
    const usable = (el) => !(el.closest('model-response, user-query, nav, [role="navigation"], header') || isInsideNavigationOrSidebar(el)) && !el.contains(composer);
    const outerOnly = (list) => list.filter(c => !list.some(o => o !== c && o.contains(c)));
    // Exact Gemini DOM chip (verified from live capture): uploader-file-preview.file-preview-chip / img.gem-attachment-style-img
    const exactChips = outerOnly(Array.from(box.querySelectorAll('uploader-file-preview')).filter(usable));
    if (exactChips.length > 0) return exactChips;
    const oneEach = (imgs) => imgs.filter((img, i) => !imgs.slice(0, i).some(o => o.src === img.src && o.parentElement === img.parentElement));
    const exactImgs = oneEach(Array.from(box.querySelectorAll('img.gem-attachment-style-img')).filter(usable));
    if (exactImgs.length > 0) return exactImgs;
    const imgs = oneEach(Array.from(box.querySelectorAll('img')).filter(img => {
      if (!usable(img) || img.closest('bard-user-menu, .gb_d, button[aria-label*="account" i]')) return false;
      const src = img.src || '';
      return src.startsWith('blob:') || src.startsWith('data:') || src.includes('googleusercontent.com');
    }));
    if (imgs.length > 0) return imgs;
    const sel = "[data-test-id*='attachment'], .attachment-card, [class*='file-preview-chip'], xap-file-preview, xap-media-preview";
    return outerOnly(Array.from(box.querySelectorAll(sel)).filter(usable));
  }

  function countAttachedImages() {
    return getAttachmentChips().length;
  }

  /** Gemini marks its input box while it holds files, even before their thumbnails are drawn. */
  function composerHoldsFiles() {
    return Boolean(getComposerBox()?.querySelector('.with-file-preview'));
  }

  /** Largest element around a chip that holds no other chip and not the text field (its remove button may be a sibling). */
  function getChipScope(chip) {
    const box = getComposerBox();
    const composer = getComposerElement();
    const others = getAttachmentChips().filter(c => c !== chip);
    let el = chip;
    while (el.parentElement && el.parentElement !== box && !el.parentElement.contains(composer) && !others.some(o => el.parentElement.contains(o))) {
      el = el.parentElement;
    }
    return el;
  }

  function findChipRemoveButton(chip) {
    return Array.from(getChipScope(chip).querySelectorAll('button, [role="button"]')).find(btn => {
      if (btn.querySelector('img')) return false; // the thumbnail itself: opens the full-screen view
      const icon = btn.querySelector('mat-icon');
      const label = [btn.getAttribute('aria-label'), btn.getAttribute('title'), btn.getAttribute('mattooltip'), btn.getAttribute('data-test-id')].filter(Boolean).join(' ').toLowerCase();
      const iconName = (icon?.getAttribute('fonticon') || icon?.getAttribute('data-mat-icon-name') || icon?.textContent || btn.textContent || '').trim().toLowerCase();
      if (/\b(view|expand|zoom|open)\b/.test(label)) return false;
      return /remove|delete|close|clear|dismiss|cancel|إزالة|حذف|удалить/.test(label) || /^(close|clear|cancel|delete|x|✕|×)$/.test(iconName);
    }) || null;
  }

  /** Removes one reference and waits until the page really shows one less. */
  async function removeChipConfirmed(chip) {
    const before = countAttachedImages();
    let btn = findChipRemoveButton(chip);
    if (!btn) {
      // The button may only be drawn on hover.
      for (const type of ['pointerenter', 'mouseenter', 'pointerover', 'mouseover']) chip.dispatchEvent(new MouseEvent(type, { bubbles: true }));
      await new Promise(r => setTimeout(r, 200));
      btn = findChipRemoveButton(chip);
    }
    if (!btn) return false;
    btn.click();
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 100));
      if (!chip.isConnected && countAttachedImages() < before) return true;
    }
    return false;
  }

  /** Same key = same picture: our file name when the chip shows it, else the thumbnail pixels, else its address. */
  function chipKey(chip) {
    const named = getChipScope(chip).outerHTML.match(/reference_(\d+)\.(?:png|jpe?g|webp|gif)/i);
    if (named) return `name:${named[1]}`;
    const img = chip.matches('img') ? chip : chip.querySelector('img');
    if (!img) return null;
    try {
      if (img.complete && img.naturalWidth > 0) {
        const cv = document.createElement('canvas');
        cv.width = cv.height = 16;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, 16, 16);
        return `px:${Array.from(ctx.getImageData(0, 0, 16, 16).data, v => v >> 4).join('')}`;
      }
    } catch (e) {} // cross-origin thumbnail: pixels not readable
    return img.src ? `src:${img.src}` : null;
  }

  /** Removes repeated references, last ones first so the original order stays. Each removal is confirmed. */
  async function removeDuplicateReferences(expected, jobId = null) {
    const found = countAttachedImages();
    let removed = 0;
    while (countAttachedImages() > expected) {
      const chips = getAttachmentChips();
      const keys = chips.map(chipKey);
      let extra = -1;
      for (let i = chips.length - 1; i > 0; i--) {
        if (keys[i] && keys.indexOf(keys[i]) < i) { extra = i; break; }
      }
      if (extra < 0 || !(await removeChipConfirmed(chips[extra]))) break;
      removed++;
    }
    const left = countAttachedImages();
    if (jobId && found > expected) {
      reportProgress(jobId, 'references_deduplicated', `Duplicate references: found ${found - expected}, removed ${removed}, now ${left}/${expected} (${left === expected ? 'deletion confirmed' : 'NOT confirmed'}).`);
    }
    return left === expected;
  }

  /** Empties the attachment strip and confirms that nothing is left (or arrives late). */
  async function clearAttachmentsConfirmed() {
    for (let round = 0; round < 30; round++) {
      const chips = getAttachmentChips();
      if (chips.length === 0) {
        await new Promise(r => setTimeout(r, 500));
        if (countAttachedImages() === 0) return true;
        continue;
      }
      if (!(await removeChipConfirmed(chips[chips.length - 1]))) return false;
    }
    return false;
  }

  /** Waits until at least `expected` references show and the number has stopped changing. */
  async function waitForAttachedImages(expected, timeoutMs, jobId = null) {
    const start = Date.now();
    let n = countAttachedImages();
    let since = Date.now();
    while (Date.now() - start < timeoutMs && !(jobId && cancelledInPage.has(jobId))) {
      if (n >= expected && Date.now() - since >= 1500) break;
      await new Promise(r => setTimeout(r, 250));
      const now = countAttachedImages();
      if (now !== n) { n = now; since = Date.now(); }
    }
    return n;
  }

  /** Exactly the requested references, or false: wait, remove duplicates, else clear and upload once more. */
  async function ensureExactReferences(images, jobId = null) {
    const n = images.length;
    const check = async () => {
      // No progress is reported while waiting, so the stall watchdog can bring a hidden tab to the front.
      let count = await waitForAttachedImages(n, 20000, jobId);
      if (count === 0 && composerHoldsFiles()) count = await waitForAttachedImages(n, 40000, jobId);
      return count === n || (count > n && await removeDuplicateReferences(n, jobId));
    };
    if (await check()) return true;
    if (jobId && cancelledInPage.has(jobId)) return false;
    reportProgress(jobId, 'reattaching_reference', `References not correct (${countAttachedImages()}/${n}). Clearing and uploading once more in the same chat...`);
    if (!(await clearAttachmentsConfirmed())) return false;
    const composer = getComposerElement();
    if (!composer) return false;
    await attachReferenceImages(images, composer, jobId);
    return check();
  }

  async function verifyPreSendState({ expectedPrompt, expectedImagesCount = 0, jobId = null }) {
    for (let attempt = 0; attempt < 3; attempt++) {
      let composer = getComposerElement();
      if (!composer || !document.body.contains(composer)) {
        // Gemini re-mounts the input box after navigation: give it a few seconds instead of 200ms.
        composer = await waitForComposer(8000);
        if (!composer) return { ok: false, reason: 'Composer input field not found or detached from DOM.' };
      }

      // Check 1: Prompt text verification
      let text = (composer.innerText || composer.textContent || composer.value || '').trim();
      if (!text || text.length < 5) {
        console.warn(`[MythicFrame BEI Verification] Text missing in live composer (attempt ${attempt + 1}). Re-injecting...`);
        setComposerText(composer, expectedPrompt);
        await new Promise(r => setTimeout(r, 250));
        text = (composer.innerText || composer.textContent || composer.value || '').trim();
        if (!text || text.length < 5) {
          if (attempt === 2) return { ok: false, reason: 'Prompt text was empty or failed to inject into composer.' };
          continue;
        }
      }

      // Check 2: "Create image" tool tag verification
      let hasTag = isCreateImageTagActive();
      if (!hasTag) {
        console.warn(`[MythicFrame BEI Verification] "Create image" tool tag missing (attempt ${attempt + 1}). Re-activating...`);
        await ensureCreateImageMode(jobId);
        await new Promise(r => setTimeout(r, 300));
        hasTag = isCreateImageTagActive();
        if (!hasTag && expectedImagesCount > 0 && attempt === 2) {
          return {
            ok: false,
            reason: '"Create image" tool tag could not be activated in Gemini Web. Without this tag, Gemini will describe references as text rather than generating an image.'
          };
        }
      }

      // Check 3: Reference image attachment cards verification
      if (expectedImagesCount > 0) {
        const composer = getComposerElement();
        const inputContainer = composer ? (composer.closest('.bottom-container, .input-area, .chat-input-container, form, main') || composer.parentElement || document.body) : document.body;

        const chips = Array.from(inputContainer.querySelectorAll(
          "[data-test-id*='attachment'], [data-test-id*='file'], mat-chip, mat-chip-row, .attachment-card, [class*='attachment'], [class*='uploader-preview'], [class*='file-preview'], [class*='image-preview'], [class*='thumbnail-wrapper'], [class*='media-preview'], [class*='preview-item'], xap-file-preview, xap-media-preview"
        )).filter(c => !c.closest('header, nav, [role="navigation"]'));

        let imageChips = chips.filter(c => {
          const t = (c.textContent || '').toLowerCase();
          return !t.includes('create image') && !t.includes('canvas') && !t.includes('deep research');
        });

        const effectiveCount = countAttachedImages();

        // Hard gate: exactly the expected number of images, no fewer and no extras
        if (effectiveCount !== expectedImagesCount) {
          console.warn(`[MythicFrame BEI Verification] Wrong number of references in composer (${effectiveCount}/${expectedImagesCount}). Checking again...`);
          if (attempt < 2) {
            await new Promise(r => setTimeout(r, 1000));
            continue;
          } else {
            return { ok: false, reason: `Wrong number of reference images in composer (${effectiveCount}/${expectedImagesCount}). Not sending.` };
          }
        }

        // Only detect genuine, visible progress indicators (exclude hidden skeleton placeholders)
        const hasSpinner = imageChips.some(c => {
          const spinner = c.querySelector('mat-progress-spinner, mat-spinner, [role="progressbar"], .uploading-spinner, .upload-progress');
          if (!spinner) return false;
          try {
            const style = window.getComputedStyle(spinner);
            return spinner.offsetParent !== null && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
          } catch (e) {
            return false;
          }
        });

        const hasError = imageChips.some(c => {
          const t = (c.textContent || '').toLowerCase();
          const hasErrorIcon = c.querySelector('mat-icon[fonticon="error"], mat-icon[fonticon="warning"], [aria-label*="error" i], [aria-label*="failed" i]');
          return (t.includes('upload failed') || t.includes('could not upload') || hasErrorIcon) && (c.offsetParent !== null);
        });

        if (hasSpinner) {
          console.log(`[MythicFrame BEI Verification] Image upload spinner active (attempt ${attempt + 1}). Waiting...`);
          await new Promise(r => setTimeout(r, 1000));
          if (attempt === 2) {
            // Check if thumbnail preview is already rendered inside chip
            const hasRenderedThumb = imageChips.some(c => {
              const img = c.querySelector('img, [style*="background-image"]');
              return img && (img.naturalWidth > 0 || (img.getAttribute('src') || '').length > 20);
            });
            if (hasRenderedThumb) {
              console.log('[MythicFrame BEI Verification] Reference thumbnail is rendered and ready. Bypassing residual spinner overlay.');
            } else {
              return { ok: false, reason: 'Reference image upload still in progress in Gemini Web after timeout.' };
            }
          } else {
            continue;
          }
        }

        if (hasError) {
          return { ok: false, reason: 'Gemini reference upload failed or was rejected by Google server.' };
        }
      }

      // Check 4: Send button verification
      const sendBtn = getSendButton();
      if (!sendBtn) {
        await new Promise(r => setTimeout(r, 200));
        const retryBtn = getSendButton();
        if (!retryBtn && attempt === 2) {
          return { ok: false, reason: 'Send button is disabled or not ready.' };
        }
      }

      // All verified!
      console.log('âœ… [MythicFrame BEI Verification] Pre-send verification passed completely!');
      return { ok: true };
    }

    return { ok: false, reason: 'Pre-send verification timed out after 3 remediation cycles.' };
  }

  function awaitPageFullSize(timeoutMs = 22000) {
    return new Promise((resolve) => {
      let done = false;
      let toastCheckInterval = null;
      const finish = (result) => {
        if (done) return;
        done = true;
        if (toastCheckInterval) clearInterval(toastCheckInterval);
        window.removeEventListener('message', onMsg);
        try { window.postMessage({ source: 'MYTHIC_BEI_CONTENT', type: 'DISARM_FULLSIZE' }, '*'); } catch (e) {}
        resolve(result);
      };
      const onMsg = (e) => {
        if (e.source !== window || !e.data || e.data.source !== 'MYTHIC_BEI_PAGE' || e.data.type !== 'FULLSIZE_CAPTURE') return;
        const d = e.data.dataUrl;
        // Only the PNG/JPEG full-size master counts; a WebP is the on-page preview.
        if (typeof d === 'string' && /^data:image\/(png|jpe?g)/i.test(d) && d.length > 700000) finish({ success: true, dataUrl: d });
      };
      window.addEventListener('message', onMsg);
      try { window.postMessage({ source: 'MYTHIC_BEI_CONTENT', type: 'ARM_FULLSIZE' }, '*'); } catch (e) {}

      // Fast-fail: detect Gemini's native "Couldn't download image" toast/snackbar
      toastCheckInterval = setInterval(() => {
        try {
          const toasts = document.querySelectorAll('mat-snack-bar-container, [role="alert"], .notification-toast, div[class*="snackbar"], div[class*="toast"]');
          for (const t of toasts) {
            const txt = (t.innerText || t.textContent || '').trim().toLowerCase();
            if (txt.includes("couldn't download") || txt.includes("could not download") || txt.includes("failed to download") || txt.includes("تعذر تنزيل")) {
              console.log('[MythicFrame BEI] Gemini native download failed server-side ("' + txt + '"). Immediately fast-failing to on-page fallback.');
              finish({ success: false, dataUrl: '', reason: 'native_download_failed' });
              return;
            }
          }
        } catch (e) {}
      }, 400);

      setTimeout(() => finish({ success: false, dataUrl: '' }), timeoutMs);
    });
  }

  async function clickDownloadForImage(imgEl, jobId) {
    try {
      const scope = (imgEl && imgEl.closest)
        ? imgEl.closest('[role="dialog"], mat-dialog-container, message-content, model-response, .response-container, [data-test-id*="response"], single-image, generated-image, image-element')
        : null;
      const searchRoot = scope || document;
      const directSel = "button[aria-label*='download' i], [role='button'][aria-label*='download' i], button[mattooltip*='download' i], button[title*='download' i], a[download][href]";
      let btn = Array.from(searchRoot.querySelectorAll(directSel)).find(b => !isInsideNavigationOrSidebar(b))
        || Array.from(document.querySelectorAll(directSel)).find(b => !isInsideNavigationOrSidebar(b));
      if (btn) {
        btn.click();
        if (jobId) reportProgress(jobId, 'full_size', 'Clicked Download control for full-size master...');
        return true;
      }
      // Never scan document.body for generic "More" buttons — that would click conversation sidebar menus!
      if (!scope) return false;
      const moreSel = "button[aria-label*='more' i], button[aria-label*='options' i], button[aria-label*='More options' i]";
      const moreBtns = Array.from(scope.querySelectorAll(moreSel)).filter(mb => !isInsideNavigationOrSidebar(mb) && !mb.closest('user-query, .user-query'));
      for (const mb of moreBtns) {
        try {
          mb.click();
          await new Promise(r => setTimeout(r, 450));
          const items = Array.from(document.querySelectorAll("[role='menuitem'], .mat-mdc-menu-item, .cdk-overlay-pane button"));
          const dl = items.find(m => /download/.test(((m.innerText || m.textContent || '') + ' ' + (m.getAttribute('aria-label') || '')).toLowerCase()));
          if (dl) {
            dl.click();
            if (jobId) reportProgress(jobId, 'full_size', 'Selected "Download" from image menu for full-size master...');
            return true;
          }
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
          const backdrop = document.querySelector('.cdk-overlay-backdrop');
          if (backdrop) backdrop.click();
        } catch (e) {}
      }
      return false;
    } catch (e) {
      console.warn('[MythicFrame BEI] clickDownloadForImage notice:', e);
      return false;
    }
  }


  async function extractFullResolutionAsset(imgOrUrl, quality = 'ultra_original') {
    let finalData = '';
    let srcUrl = '';

    if (typeof imgOrUrl === 'string') {
      srcUrl = imgOrUrl;
      if (imgOrUrl.startsWith('data:image')) {
        finalData = imgOrUrl;
      } else {
        try {
          finalData = await protocol.fetchBlobAsBase64(srcUrl, quality);
        } catch (e) {
          finalData = srcUrl;
        }
      }
    } else if (imgOrUrl) {
      const rawSrc = imgOrUrl.currentSrc || imgOrUrl.src || '';
      srcUrl = rawSrc;
      try {
        if (rawSrc.startsWith('blob:')) {
          finalData = await protocol.fetchBlobAsBase64(rawSrc, quality);
        } else if (rawSrc.startsWith('data:image')) {
          finalData = rawSrc;
        } else {
          finalData = await protocol.imageToBase64(imgOrUrl, quality);
        }
      } catch (e) {
        finalData = srcUrl;
      }
    }

    if ((!finalData || !finalData.startsWith('data:image')) && srcUrl) {
      try {
        finalData = await protocol.fetchBlobAsBase64(srcUrl, quality);
      } catch (e) {}
    }

    return { finalData, srcUrl };
  }

  /**
   * Full-size (2K) master capture: Gemini only renders the high-res image when its native
   * Download runs (2-step generation), and saves it via a page blob: download. The bytes are
   * captured in-page (page_hook.js, MAIN world) and by the background worker for direct-URL
   * setups. Returns a data URL, or '' when the master could not be captured.
   */
  async function captureFullSizeMaster(imgEl, jobId, quality = 'ultra_original') {
    if (quality === 'standard' || !imgEl || typeof chrome === 'undefined' || !chrome.runtime) return '';
    try {
      reportProgress(jobId, 'full_size', 'Requesting Gemini full-size (2K) master via Download...');
      const pagePromise = awaitPageFullSize(45000);
      const bgPromise = chrome.runtime.sendMessage({ type: 'ARM_FULLSIZE_CAPTURE', data: { jobId } }).catch(() => ({ success: false, dataUrl: '' }));
      await new Promise(r => setTimeout(r, 400));
      const clicked = await clickDownloadForImage(imgEl, jobId);
      if (clicked) {
        const hb = setInterval(() => reportProgress(jobId, 'full_size', 'Rendering full-size (2K) master...'), 3000);
        let pageRes = null, bgRes = null;
        try { [pageRes, bgRes] = await Promise.all([pagePromise, bgPromise]); } finally { clearInterval(hb); }
        const cap = [pageRes, bgRes].find(r => r && r.success && typeof r.dataUrl === 'string' && /^data:image\/(png|jpe?g)/i.test(r.dataUrl) && r.dataUrl.length > 700000);
        if (cap) {
          reportProgress(jobId, 'full_size_captured', `Full-size master captured (${Math.round(cap.dataUrl.length / 1024)} KB).`);
          try { chrome.runtime.sendMessage({ type: 'REMOVE_FULLSIZE_DOWNLOAD', data: { jobId } }); } catch (e) {}
          return cap.dataUrl;
        }
      } else {
        try { window.postMessage({ source: 'MYTHIC_BEI_CONTENT', type: 'DISARM_FULLSIZE' }, '*'); } catch (e) {}
        try { chrome.runtime.sendMessage({ type: 'DISARM_FULLSIZE_CAPTURE', data: { jobId } }); } catch (e) {}
        if (pagePromise && pagePromise.catch) pagePromise.catch(() => {});
        if (bgPromise && bgPromise.catch) bgPromise.catch(() => {});
      }
    } catch (e) {
      console.warn('[MythicFrame BEI] Full-size capture notice:', e);
    }
    return '';
  }

  function normalizeTurnText(t) {
    return String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  // Many prompts share a long opening (same character, same style) and differ only near the end
  // (Run / Walk / Ultimate). Matching only the first 160 chars picked an older turn. Check head AND tail.
  function turnTextMatchesPrompt(text, prompt) {
    const t = normalizeTurnText(text);
    const p = normalizeTurnText(prompt).replace(/^create image:\s*/, '');
    if (!p) return false;
    const head = p.slice(0, 160);
    const tail = p.length > 160 ? p.slice(-120) : '';
    return t.includes(head) && (!tail || t.includes(tail));
  }

  /**
   * Finds the model response that answers THIS job's prompt (the turn after the last user
   * query containing the prompt). Returns { query, response } — response may be null while
   * Gemini has not started answering. Returns null when the prompt is not in the chat.
   * Never falls back to an older turn's image.
   */
  function findTurnForPrompt(prompt) {
    const queries = Array.from(document.querySelectorAll('user-query, .user-query, [data-test-id*="user-query"]'))
      .filter(q => !q.parentElement || !q.parentElement.closest('user-query, .user-query'));
    const responses = Array.from(document.querySelectorAll('model-response, [data-test-id*="model-response"], div.response-container'))
      .filter(r => !r.closest('user-query, .user-query, .chat-input-container'));
    const snippet = normalizeTurnText(prompt).slice(0, 160);
    if (queries.length === 0) {
      // Unknown layout: only trust a response if there is exactly one turn on the page.
      return responses.length === 1 ? { query: null, response: responses[0] } : null;
    }
    let query = null;
    for (let i = queries.length - 1; i >= 0; i--) {
      if (snippet && turnTextMatchesPrompt(queries[i].textContent, prompt)) { query = queries[i]; break; }
    }
    if (!query) return null;
    const response = responses.find(r => query.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING) || null;
    return { query, response };
  }

  let recoveringJobId = null;

  async function handleJobRecovery(jobId, prompt, chatUrl, quality = "ultra_original", aspectRatio = "1:1", modelQuality = "auto", images = []) {
    // The main executePrompt watcher is still alive in this page (e.g. Gemini only changed the URL
    // to /app/<chat id> after submission). A second watcher here used to grab the half-rendered
    // preview (mixed old/new image) and return it before the real full-size image.
    if (activeRunningJobId === jobId || recoveringJobId === jobId) {
      console.log(`[MythicFrame BEI] Job ${jobId} is already being watched in this page. Recovery skipped.`);
      return;
    }
    console.log(`[MythicFrame BEI] Starting recovery for job ${jobId} after tab reload...`);
    recoveringJobId = jobId;
    activeRunningJobId = jobId;
    ensureBackgroundCpuAwake();
    reportProgress(jobId, 'recovering', 'Tab reloaded: waiting for this job\'s result in the chat...');

    const startedAt = Date.now();
    const TIMEOUT_MS = 600000;
    let lastSrc = null;
    let stablePolls = 0;
    let sawTurn = false;
    let finishedNoImageSince = 0;

    const stop = () => {
      if (recoveringJobId === jobId) recoveringJobId = null;
      if (activeRunningJobId === jobId) activeRunningJobId = null;
    };
    const fail = (error) => {
      stop();
      try { chrome.runtime.sendMessage({ type: 'GENERATION_FAILED', data: { jobId, error } }); } catch (e) {}
    };

    const sentConv = (String(chatUrl || '').match(/\/app\/([a-zA-Z0-9_-]{8,})/) || [])[1] || null;

    while (true) {
      await new Promise(r => setTimeout(r, 1500));
      if (recoveringJobId !== jobId) return; // cancelled or replaced
      const hereConv = (window.location.pathname.match(/\/app\/([a-zA-Z0-9_-]{8,})/) || [])[1] || null;
      if (sentConv && hereConv && hereConv !== sentConv) {
        return fail(`Stale result guard: tab is in chat ${hereConv}, but the prompt was sent in chat ${sentConv}. Not taking a result from another chat.`);
      }
      if (Date.now() - startedAt > TIMEOUT_MS) return fail('Recovery timed out waiting for the generated image after tab reload.');

      const turn = findTurnForPrompt(prompt);
      if (!turn) {
        // The prompt was already submitted but is not in this chat (reload landed elsewhere).
        // Fail instead of re-sending: a re-send would create a duplicate generation.
        if (!sawTurn && Date.now() - startedAt > 45000) {
          return fail('Prompt not found in the chat after tab reload; not re-sending to avoid a duplicate.');
        }
        continue;
      }
      sawTurn = true;
      const response = turn.response;
      if (!response || isModelResponseGenerating(response) || getStopButton()) {
        lastSrc = null; stablePolls = 0; finishedNoImageSince = 0;
        continue;
      }

      // GIF / animate jobs: deliver the raw animated file from <generated-video> (never flatten it).
      const gifEl = response.querySelector('generated-video img.gif-image, generated-video img, generated-video video');
      const gifSrc = gifEl && (gifEl.currentSrc || gifEl.src);
      if (gifSrc && (gifEl.tagName !== 'IMG' || gifEl.complete)) {
        let data = null;
        try {
          const blob = await (await fetch(gifSrc)).blob();
          data = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(null); fr.readAsDataURL(blob); });
        } catch (e) {}
        if (recoveringJobId !== jobId) return;
        stop();
        try {
          chrome.runtime.sendMessage({
            type: 'GENERATION_COMPLETED',
            data: {
              jobId, image: data || gifSrc, target: 'gemini',
              metadata: {
                srcUrl: gifSrc, width: gifEl.naturalWidth || gifEl.videoWidth || 640, height: gifEl.naturalHeight || gifEl.videoHeight || 360,
                retrievalMethod: 'recovered_animated', imageFormat: data ? 'base64' : 'url', imageSize: (data || '').length,
                chatName: extractActiveChatName(), chatUrl: window.location.href
              }
            }
          });
        } catch (e) {}
        return;
      }

      const imgs = protocol.getAllImagesRecursively(response)
        .filter(img => protocol.isGeneratedImage(img) && img.complete && (img.naturalWidth > 120 || img.naturalHeight > 120));
      const img = imgs[imgs.length - 1];
      if (!img && /\b(gif|animation|animated|video)\b/i.test(response.innerText || '') && Date.now() - startedAt < 150000) continue; // GIF still loading
      if (!img) {
        if (!finishedNoImageSince) finishedNoImageSince = Date.now();
        if (Date.now() - finishedNoImageSince > 30000) {
          const text = (response.innerText || '').trim().slice(0, 200);
          return fail(`Gemini finished without an image${text ? `: ${text}` : ''}`);
        }
        continue;
      }
      finishedNoImageSince = 0;

      // Require the same final image on two consecutive polls (no mid-render frames).
      const src = img.currentSrc || img.src || '';
      if (src && src === lastSrc) stablePolls++; else { lastSrc = src; stablePolls = 0; }
      if (stablePolls < 1) continue;

      reportProgress(jobId, 'capturing_image', 'Recovered finished image after reload. Extracting full-size asset...');
      let finalData = await captureFullSizeMaster(img, jobId, quality);
      let retrievalMethod = 'recovered_fullsize';
      let srcUrl = src;
      if (!finalData) {
        const extracted = await extractFullResolutionAsset(img, quality);
        finalData = extracted.finalData;
        srcUrl = extracted.srcUrl || src;
        retrievalMethod = 'recovered_preview';
      }
      if (recoveringJobId !== jobId) return;
      stop();
      const isBase64 = typeof finalData === 'string' && finalData.startsWith('data:image');
      try {
        chrome.runtime.sendMessage({
          type: 'GENERATION_COMPLETED',
          data: {
            jobId,
            image: finalData || srcUrl,
            target: 'gemini',
            metadata: {
              srcUrl,
              width: img.naturalWidth || 1024,
              height: img.naturalHeight || 1024,
              retrievalMethod,
              imageFormat: isBase64 ? 'base64' : 'url',
              imageSize: (finalData || '').length,
              chatName: extractActiveChatName(),
              chatUrl: window.location.href
            }
          }
        });
      } catch (e) {}
      return;
    }
  }

  async function executePrompt(jobId, prompt, timeoutSeconds = 150, images = [], quality = "ultra_original", aspectRatio = "1:1", modelQuality = "auto", retryCount = 0, chatSessionMode = "same_chat", mode = "image", prevOwnSnippet = "") {
    const animatedMode = mode === "gif" || mode === "animate";
    if (cancelledInPage.has(jobId)) {
      console.warn(`[MythicFrame BEI] Job ${jobId} was cancelled/dropped before starting.`);
      return;
    }
    // Deduplication guard: ignore redundant dispatches for the exact same active jobId
    // Same job dispatched twice (message + executeScript fallback): ignore the copy at ANY stage.
    // The old guard only worked after send (the interval exists only then), so two runs uploaded and sent in parallel.
    if (activeRunningJobId === jobId && retryCount === 0) {
      console.log(`[MythicFrame BEI] Job ${jobId} is already in-flight on this tab. Ignoring duplicate dispatch.`);
      return;
    }

    // Terminate any stale background polling interval from previous runs to prevent duplicate loops
    if (window.__MYTHIC_BEI_ACTIVE_INTERVAL__) {
      clearInterval(window.__MYTHIC_BEI_ACTIVE_INTERVAL__);
      window.__MYTHIC_BEI_ACTIVE_INTERVAL__ = null;
    }

    activeRunningJobId = jobId;
    ensureBackgroundCpuAwake();
    let keepAlivePort = null;
    // Ask the MAIN-world shim (page_visibility.js) to keep this page exempt from background
    // timer throttling for the duration of the job (auto-expires after the TTL).
    try { window.postMessage({ source: 'MYTHIC_BEI_CONTENT', type: 'KEEP_AWAKE', on: true, ttlMs: ((Number(timeoutSeconds) || 300) * 1000) + 180000 }, '*'); } catch (e) {}
    try {
      if (chrome.runtime && chrome.runtime.connect) {
        keepAlivePort = chrome.runtime.connect({ name: 'mythicframe-bei-keepalive' });
      }
    } catch (e) {}

    reportProgress(jobId, 'connecting', 'Connecting to Gemini Web composer...');
    const initialConversationId = protocol.extractConversationId ? protocol.extractConversationId(window.location.href) : null;

    // Wait up to 30 seconds for the composer element to become available in SPA DOM
    let composer = await waitForComposer(30000);

    if (!composer) {
      // Usually a half-mounted page after a stall + reload. Load a clean chat page once; the reload
      // recovery re-dispatches this (unsent) job there. Only fail on the second miss.
      const navKey = `mf_composer_nav_${jobId}`;
      let tried = false;
      try { tried = sessionStorage.getItem(navKey) === '1'; sessionStorage.setItem(navKey, '1'); } catch (e) { tried = true; }
      if (!tried) {
        const u = window.location.pathname.match(/^\/u\/\d+/);
        console.warn('[MythicFrame BEI] Composer not found; loading a clean chat page and retrying once.');
        reportProgress(jobId, 'connecting', 'Composer not found; reloading a clean chat page and retrying...');
        if (keepAlivePort) keepAlivePort.disconnect();
        activeRunningJobId = null;
        navigateCleanChat(u ? u[0] : '');
        return;
      }
      if (keepAlivePort) keepAlivePort.disconnect();
      if (activeRunningJobId === jobId) activeRunningJobId = null;
      try {
        chrome.runtime.sendMessage({
          type: 'GENERATION_FAILED',
          data: { jobId, error: 'Gemini Web composer input field not found after waiting (also after reloading a clean chat page).', reason: 'composer_missing' }
        });
      } catch (e) {}
      return;
    }

    // Same account on another device: Gemini syncs chats, so this thread may now hold that device's prompts.
    // The last message must be the one this device sent; otherwise start a chat of our own.
    if (chatSessionMode === 'same_chat' && retryCount === 0 && prevOwnSnippet && window.location.pathname.match(/\/app\/[a-zA-Z0-9_-]{8,}/)) {
      const queries = document.querySelectorAll('user-query');
      const last = queries[queries.length - 1];
      const lastText = last ? normalizeForMatch(last.textContent) : '';
      if (lastText && !lastText.includes(prevOwnSnippet)) {
        chatSessionMode = 'new_chat';
        console.log('[MythicFrame BEI] The last message in this chat was not sent from this device. Starting a new chat.');
        try { chrome.runtime.sendMessage({ type: 'CHAT_SESSION_RESET', data: { jobId, reason: 'chat has newer messages from another device' } }); } catch (e) {}
      }
    }

    // Only if chatSessionMode === 'new_chat' and currently in an existing conversation thread, start a clean chat!
    if (chatSessionMode === 'new_chat' && window.location.pathname.match(/\/app\/[a-zA-Z0-9_-]{8,}/)) {
      // Only the real "New chat" control. The old a[href*="/app"] also matched every recent-chat link in the
      // sidebar (/app/<id>), so "new chat" opened an existing synced chat, often one another PC was using.
      const isNewChatHref = (el) => {
        const href = el.getAttribute && el.getAttribute('href');
        return !href || /^(https:\/\/gemini\.google\.com)?(\/u\/\d+)?\/app\/?(\?.*)?$/.test(href);
      };
      const newChatBtn = Array.from(document.querySelectorAll('button[aria-label*="New chat" i], a[aria-label*="New chat" i], [data-test-id="new-chat-button"], a[href="/app"], a[href$="/app"]'))
        .find(el => isNewChatHref(el));
      const threadBefore = window.location.pathname;
      if (newChatBtn) {
        console.log('[MythicFrame BEI] In existing chat thread. Clicking New Chat button to reset composer...');
        newChatBtn.click();
        await new Promise(r => setTimeout(r, 1500));
        composer = await waitForComposer(10000) || composer;
      }
      // Still in a thread (button missing, or the click landed in another chat): load a clean /app page.
      // The reload recovery re-dispatches this job (not yet submitted) into the fresh chat.
      if (/\/app\/[a-zA-Z0-9_-]{8,}/.test(window.location.pathname)) {
        const u = window.location.pathname.match(/^\/u\/\d+/);
        console.warn(`[MythicFrame BEI] New chat did not open (was ${threadBefore}, now ${window.location.pathname}); loading a clean chat page.`);
        navigateCleanChat(u ? u[0] : '');
        return;
      }
    }

    // A "new" chat must really be empty: earlier turns here mean old GIFs/images could be returned.
    if (chatSessionMode === 'new_chat' && retryCount === 0) {
      const oldTurns = document.querySelectorAll('user-query, model-response').length;
      if (oldTurns > 0) {
        const key = `mf_newchat_nav_${jobId}`;
        const u = window.location.pathname.match(/^\/u\/\d+/);
        if (!sessionStorage.getItem(key)) {
          sessionStorage.setItem(key, '1');
          console.warn(`[MythicFrame BEI] new_chat requested but the page has ${oldTurns} earlier turns; loading a clean chat page.`);
          reportProgress(jobId, 'connecting', 'Chat is not empty; loading a clean new chat...');
          if (keepAlivePort) keepAlivePort.disconnect();
          activeRunningJobId = null;
          navigateCleanChat(u ? u[0] : '');
          return;
        }
        activeRunningJobId = null;
        if (keepAlivePort) keepAlivePort.disconnect();
        try { chrome.runtime.sendMessage({ type: 'GENERATION_FAILED', data: { jobId, error: `Not a new chat: the page still has ${oldTurns} earlier turns after loading a clean chat. Not sending.`, reason: 'not_new_chat' } }); } catch (e) {}
        return;
      }
    }

    // Signed-out page: the input box still works, but there is no account behind it. Don't send.
    const stopIfSignedOut = () => {
      if (getGeminiAuthState() !== 'signed_out') return false;
      clearComposer();
      activeRunningJobId = null;
      if (keepAlivePort) keepAlivePort.disconnect();
      try {
        chrome.runtime.sendMessage({
          type: 'GENERATION_FAILED',
          data: { jobId, error: 'Google account is signed out on this tab. Prompt was not sent.', signedOut: true, reason: 'signed_out' }
        });
      } catch (e) {}
      return true;
    };
    if (stopIfSignedOut()) return;

    // The account is out of image quota: Gemini shows a banner above the input box. Don't send.
    const limitBanner = findComposerLimitBanner();
    if (limitBanner) {
      activeRunningJobId = null;
      if (keepAlivePort) keepAlivePort.disconnect();
      console.warn(`[MythicFrame BEI] Account limit banner before sending: "${limitBanner}"`);
      try {
        chrome.runtime.sendMessage({
          type: 'GENERATION_FAILED',
          data: { jobId, error: `Gemini account limit reached: "${limitBanner}"`, isRateLimited: true, limitKind: 'hard', limitText: limitBanner }
        });
      } catch (e) {}
      return;
    }

    // The chat this job works in, fixed BEFORE clearing/uploading. A switch to another thread during
    // upload used to be recorded as the "upload chat", so the same-chat check passed on the wrong chat.
    const jobChatPath = window.location.pathname;
    const isBareApp = (p) => /^(\/u\/\d+)?\/(app|image)\/?$/.test(p);
    if (chatSessionMode === 'new_chat' && !isBareApp(jobChatPath)) {
      activeRunningJobId = null;
      if (keepAlivePort) keepAlivePort.disconnect();
      try { chrome.runtime.sendMessage({ type: 'GENERATION_FAILED', data: { jobId, error: `Not a new chat: new_chat requested but the tab is on ${jobChatPath} before upload. Not sending.`, reason: 'not_new_chat' } }); } catch (e) {}
      return;
    }

    // Abort immediately without sending (zero quota used) if Gemini switched chats mid-setup or job was cancelled.
    const abortIfSwitchedChat = (stage) => {
      if (cancelledInPage.has(jobId)) {
        clearComposer();
        if (activeRunningJobId === jobId) activeRunningJobId = null;
        if (keepAlivePort) keepAlivePort.disconnect();
        return true;
      }
      const nowPath = window.location.pathname;
      const driftedFromStart = jobChatPath && nowPath !== jobChatPath;
      const driftedIntoThread = chatSessionMode === 'new_chat' && !isBareApp(nowPath);
      if (driftedFromStart || driftedIntoThread) {
        const msg = `Chat switched during "${stage}" (${jobChatPath} -> ${nowPath}) while chat mode was ${chatSessionMode}. Prompt was not sent, no quota used.`;
        console.error(`[MythicFrame BEI] ${msg}`);
        clearComposer();
        if (activeRunningJobId === jobId) activeRunningJobId = null;
        if (keepAlivePort) keepAlivePort.disconnect();
        try {
          chrome.runtime.sendMessage({ type: 'GENERATION_FAILED', data: { jobId, error: msg, reason: 'chat_switched' } });
        } catch (e) {}
        return true;
      }
      return false;
    };

    // Always clear the composer of any previous dirty text or failed attachment chips before starting!
    reportProgress(jobId, 'clearing', 'Preparing pristine composer...');
    clearComposer();
    await new Promise(r => setTimeout(r, 350));
    if (abortIfSwitchedChat('clearing')) return;
    composer = getComposerElement() || composer;

    // Ensure prompt explicitly requests image creation if not already tagged
    let promptToSend = prompt;
    if (!promptToSend.toLowerCase().startsWith('create image:') && !promptToSend.toLowerCase().startsWith('create an image')) {
      promptToSend = `Create image: ${promptToSend}`;
    }

    // 1. Attach reference image(s) FIRST if any exist, waiting for upload to fully complete
    if (images && images.length > 0) {
      const maxUploadWait = Math.max((timeoutSeconds || 150) * 1000, 120000);
      const uploadSuccess = await attachReferenceImages(images, composer, jobId, maxUploadWait);
      if (!uploadSuccess) {
        console.warn('[MythicFrame BEI] Reference image upload did not attach to composer. Proceeding with text prompt...');
      }

      // Crucial: Wait for Angular DOM stabilization after reference card attaches
      await new Promise(r => setTimeout(r, 800));
    }

    // Always re-acquire FRESH composer element from DOM (guards against Angular detached nodes)
    composer = getComposerElement();
    if (!composer) {
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 100));
        composer = getComposerElement();
        if (composer) break;
      }
    }

    // 2. Activate native "Create image" tool mode
    reportProgress(jobId, 'create_image_mode', `Activating native "Create image" tool mode (AR: ${aspectRatio || '1:1'})...`);
    await ensureCreateImageMode(jobId, aspectRatio || '1:1');
    await new Promise(r => setTimeout(r, 400));

    // 3. Inject prompt text and FOCUS the composer FIRST — Gemini hides the Aspect ratio / Format / Resolution
    // toolbar unless the text field is focused.
    composer = getComposerElement() || composer;
    if (abortIfSwitchedChat('before_prompt_text')) return;
    reportProgress(jobId, 'submitting_prompt', 'Injecting prompt directive into composer...');
    setComposerText(composer, promptToSend);
    try { composer.focus(); composer.click(); } catch (e) {}
    await new Promise(r => setTimeout(r, 450));
    if (abortIfSwitchedChat('after_prompt_text')) return;

    // 4. NOW select Aspect ratio, Format -> GIF (for gif/animate mode), and model quality while composer is focused
    if (aspectRatio) {
      await selectNativeAspectRatio(aspectRatio);
      await new Promise(r => setTimeout(r, 300));
    }
    const jobExtras = pageJobExtras.get(jobId) || {};
    if (animatedMode || (jobExtras.format && String(jobExtras.format).trim())) {
      const targetFormat = animatedMode ? 'GIF' : String(jobExtras.format).trim();
      const formatOk = await selectComposerMenuOption(/\bformat\b/i, targetFormat);
      console.log(`[MythicFrame BEI] Native Format -> ${targetFormat} selection: ${formatOk ? 'OK' : 'control not shown'}`);
      reportProgress(jobId, 'format_selected', `Format -> ${targetFormat}: ${formatOk ? 'OK' : 'control not shown'}`);
      await new Promise(r => setTimeout(r, 250));
    }
    if (!animatedMode && jobExtras.resolution && String(jobExtras.resolution).trim()) {
      const targetRes = String(jobExtras.resolution).trim();
      const resOk = await selectComposerMenuOption(/resolution|high_quality|\b[12]k\b/i, targetRes);
      console.log(`[MythicFrame BEI] Native Resolution -> ${targetRes} selection: ${resOk ? 'OK' : 'control not shown'}`);
      reportProgress(jobId, 'resolution_selected', `Resolution -> ${targetRes}: ${resOk ? 'OK' : 'control not shown'}`);
      await new Promise(r => setTimeout(r, 250));
    }
    if (modelQuality && modelQuality !== 'default' && modelQuality !== 'auto') {
      await selectNativeModelQuality(modelQuality);
      await new Promise(r => setTimeout(r, 350));
    }

    let refChatPath = null;
    // 4b. Reference gate: the character reference must be attached in THIS chat before sending.
    // Never send without it and never open a new chat for this: re-attach in place once, then fail.
    if (images && images.length > 0) {
      reportProgress(jobId, 'awaiting_reference', 'Waiting for the reference image to show in the composer...');
      const exact = await ensureExactReferences(images, jobId);
      const attached = countAttachedImages();
      composer = getComposerElement() || composer;
      if (exact && !(composer.innerText || composer.value || '').trim()) {
        setComposerText(composer, promptToSend);
      }
      if (!exact) {
        if (cancelledInPage.has(jobId) && abortIfSwitchedChat('references')) return;
        clearComposer();
        if (activeRunningJobId === jobId) activeRunningJobId = null;
        if (keepAlivePort) keepAlivePort.disconnect();
        const why = attached > images.length ? 'Duplicate reference images could not be removed' : 'Reference image not attached';
        try {
          chrome.runtime.sendMessage({ type: 'GENERATION_FAILED', data: { jobId, error: `${why} (${attached}/${images.length}); prompt was not sent so a different character is not drawn.` } });
        } catch (e) {}
        return;
      }
      if (abortIfSwitchedChat('references_confirmed')) return;
      refChatPath = jobChatPath;
      reportProgress(jobId, 'references_confirmed', `Reference confirmed in composer (${attached}/${images.length}) in ${refChatPath}.`);
      await new Promise(r => setTimeout(r, 600));
    }

    // 5. STRICT PRE-SEND VERIFICATION GATE ("THE BOUNCER")
    reportProgress(jobId, 'verifying', 'Verifying composer state before submission...');
    const verification = await verifyPreSendState({
      expectedPrompt: promptToSend,
      expectedImagesCount: images ? images.length : 0,
      jobId
    });

    if (!verification.ok) {
      console.error('[MythicFrame BEI] PRE-SEND VERIFICATION FAILED:', verification.reason);
      clearComposer();
      if (activeRunningJobId === jobId) activeRunningJobId = null;
      if (keepAlivePort) keepAlivePort.disconnect();
      try {
        chrome.runtime.sendMessage({
          type: 'GENERATION_FAILED',
          data: {
            jobId,
            error: `Pre-send verification aborted submission: ${verification.reason}`
          }
        });
      } catch (e) {}
      return;
    }

    // Snapshot existing images, urls, AND responses across entire DOM
    const existingImages = new Set();
    protocol.getAllImagesRecursively(document.body).forEach(img => {
      if (img.src) existingImages.add(img.src);
      if (img.currentSrc) existingImages.add(img.currentSrc);
      const attrSrc = img.getAttribute('src');
      if (attrSrc) existingImages.add(attrSrc);
    });

    const existingUrls = new Set();
    protocol.extractImageUrlsFromNode(document.body).forEach(u => existingUrls.add(u));

    const existingVideos = new Set();
    Array.from(document.querySelectorAll('video')).forEach(v => {
      if (v.src) existingVideos.add(v.src);
      if (v.currentSrc) existingVideos.add(v.currentSrc);
      const srcEl = v.querySelector('source');
      if (srcEl && srcEl.src) existingVideos.add(srcEl.src);
    });

    const existingAudios = new Set();
    Array.from(document.querySelectorAll('audio')).forEach(a => {
      if (a.src) existingAudios.add(a.src);
      if (a.currentSrc) existingAudios.add(a.currentSrc);
      const srcEl = a.querySelector('source');
      if (srcEl && srcEl.src) existingAudios.add(srcEl.src);
    });

    const existingResponses = new Set(
      document.querySelectorAll('model-response, message-content, div.response-container, [data-test-id*="response"]')
    );

    // Track baseline model responses so we NEVER inspect previous turns or user turns
    const baselineModelResponses = Array.from(document.querySelectorAll('model-response, message-content, [data-test-id*="model-response"], [data-test-id*="response"], .model-response-text, .response-container, conversation-turn'))
      .filter(r => !r.closest('user-query, .user-query, .chat-input-container'));
    const baselineResponseCount = baselineModelResponses.length;

    // Own-turn scoping: Gemini syncs chats across devices, so another PC on the same account can add
    // turns to this chat. Only responses under THIS job's prompt (a user query that is new since the
    // baseline and contains our prompt text, up to the next user query) may count as our result.
    const USER_QUERY_SEL = 'user-query, .user-query, [data-test-id*="user-query"]';
    const topQueries = () => Array.from(document.querySelectorAll(USER_QUERY_SEL))
      .filter(q => !q.parentElement || !q.parentElement.closest('user-query, .user-query'));
    const baselineQueries = new Set(topQueries());
    // GIF sources already on the page before submission (any chat): never a valid result for this job.
    const baselineGifSrcs = new Set(Array.from(document.querySelectorAll('generated-video img, generated-video video'))
      .map(el => el.currentSrc || el.src).filter(Boolean));
    const ownSnippet = normalizeTurnText(prompt).slice(0, 160);
    let ownQuery = null;
    const findOwnQuery = () => {
      if (ownQuery && ownQuery.isConnected) return ownQuery;
      ownQuery = null;
      const fresh = topQueries().filter(q => !baselineQueries.has(q));
      for (let i = fresh.length - 1; i >= 0; i--) {
        if (turnTextMatchesPrompt(fresh[i].textContent, prompt)) { ownQuery = fresh[i]; break; }
      }
      if (!ownQuery) {
        for (let i = fresh.length - 1; i >= 0; i--) {
          if (ownSnippet && normalizeTurnText(fresh[i].textContent).includes(ownSnippet)) { ownQuery = fresh[i]; break; }
        }
      }
      return ownQuery;
    };
    /** Responses that belong to this job's turn. Falls back to the old baseline slice only when the page has no user-query elements at all. */
    const ownTurnResponses = (list) => {
      const queries = topQueries();
      if (queries.length === 0) return list.slice(baselineResponseCount);
      const q = findOwnQuery();
      if (!q) return [];
      const next = queries.find(x => q.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING) || null;
      return list.filter(r => (q.compareDocumentPosition(r) & Node.DOCUMENT_POSITION_FOLLOWING) &&
        (!next || (r.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING)));
    };

    // Wait until send button is enabled (not disabled, not aria-disabled)
    let sendBtn = getSendButton();
    if (!sendBtn) {
      for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 200));
        sendBtn = getSendButton();
        if (sendBtn) break;
      }
    }

    // Click send button
    if (!contextAlive()) return;
    if (cancelledInPage.has(jobId)) {
      console.warn(`[MythicFrame BEI] Job ${jobId} was cancelled/dropped before send; not sending.`);
      clearComposer();
      if (activeRunningJobId === jobId) activeRunningJobId = null;
      if (keepAlivePort) keepAlivePort.disconnect();
      return;
    }
    // PRE-SEND CHECKLIST: references, same chat, prompt text, Create image tag, aspect ratio, resolution, format, model.
    {
      const extras = pageJobExtras.get(jobId) || {};
      const check = await runPreSendChecklist({ images, refChatPath: jobChatPath, promptToSend, aspectRatio, modelQuality, resolution: animatedMode ? null : extras.resolution, format: extras.format || (animatedMode ? 'GIF' : null), newChat: chatSessionMode === 'new_chat' });
      console.log(`[MythicFrame BEI] Pre-send checklist: ${check.summary}`);
      reportProgress(jobId, check.ok ? 'presend_checklist_ok' : 'presend_checklist_failed', `Pre-send checklist: ${check.summary}`);
      if (!check.ok) {
        const refFail = check.failed.some(i => i.name === 'references' || i.name === 'same_chat');
        clearComposer();
        activeRunningJobId = null;
        if (keepAlivePort) keepAlivePort.disconnect();
        const what = check.failed.map(i => `${i.name} (want ${i.expected}, page ${i.seen})`).join(', ');
        try {
          chrome.runtime.sendMessage({ type: 'GENERATION_FAILED', data: { jobId, error: `${refFail ? 'Reference image not attached correctly at send time' : 'Pre-send checklist failed'}: ${what}. Prompt was not sent, no quota used.`, checklist: check.items } });
        } catch (e) {}
        return;
      }
    }
    if (stopIfSignedOut()) return;
    if (!sendBtn || !sendBtn.isConnected) sendBtn = getSendButton();
    if (sendBtn) {
      console.log('ðŸš€ [MythicFrame BEI] Send button found and clicked!');
      sendBtn.click();
    } else {
      console.warn('âš ï¸ [MythicFrame BEI] Send button not found in DOM! Attempting dispatchEvent Enter...');
      // Fallback: Dispatch Enter key
      composer.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true
      }));
    }

    reportProgress(jobId, 'generating', 'Prompt submitted! Waiting for Gemini / Imagen 3 generation...');
    console.log(`[MythicFrame BEI] Prompt submitted for job ${jobId}. Watching for generated image...`);
    try {
      chrome.runtime.sendMessage({
        type: 'PROMPT_SUBMITTED',
        data: { jobId, chatUrl: window.location.href }
      });
    } catch (e) {}

    // Observe mutations and polls for generated images
    const startTime = Date.now();
    const timeoutMs = (timeoutSeconds || 150) * 1000;
    let lastHeartbeatTime = Date.now();
    let imageDelivered = false;
    let jobCancelled = false;

    const handleCancel = (reason = 'User stopped generation in Gemini Web') => {
      if (imageDelivered || jobCancelled) return;
      jobCancelled = true;
      activeRunningJobId = null;
      activeCancelHandler = null;
      if (window.__MYTHIC_BEI_ACTIVE_INTERVAL__ === checkInterval) {
        clearInterval(checkInterval);
        window.__MYTHIC_BEI_ACTIVE_INTERVAL__ = null;
      } else {
        clearInterval(checkInterval);
      }
      if (keepAlivePort) keepAlivePort.disconnect();
      clickStopButton();
      clearComposer();

      console.log(`[MythicFrame BEI] Generation cancelled for job ${jobId}: ${reason}`);
      try {
        chrome.runtime.sendMessage({
          type: 'GENERATION_CANCELLED',
          data: {
            jobId,
            reason
          }
        });
      } catch (e) {}
    };

    activeRunningJobId = jobId;
    activeCancelHandler = handleCancel;

    const deliverImage = async (imgOrUrl, width, height) => {
      if (imageDelivered || jobCancelled) return;
      imageDelivered = true;
      activeRunningJobId = null;
      activeCancelHandler = null;
      if (window.__MYTHIC_BEI_ACTIVE_INTERVAL__ === checkInterval) {
        clearInterval(checkInterval);
        window.__MYTHIC_BEI_ACTIVE_INTERVAL__ = null;
      } else {
        clearInterval(checkInterval);
      }
      if (keepAlivePort) keepAlivePort.disconnect();

      reportProgress(jobId, 'capturing_image', 'Generated artwork detected! Extracting high-resolution asset...');

      let finalData = '';
      let srcUrl = (typeof imgOrUrl === 'string') ? imgOrUrl : (imgOrUrl.currentSrc || imgOrUrl.src || '');

      // Animated result (GIF / video): keep the original bytes; canvas or full-size paths would flatten it to one frame.
      if (animatedMode && srcUrl) {
        try {
          const blob = await (await fetch(srcUrl)).blob();
          finalData = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
          console.log(`[MythicFrame BEI] Captured animated result for job ${jobId} (${blob.type}, ${Math.round(blob.size / 1024)} KB)`);
        } catch (e) {
          console.warn('[MythicFrame BEI] Animated capture failed, falling back:', e);
        }
      }

      // Full-size (2K) master capture via Gemini's native Download (see captureFullSizeMaster).
      if (!finalData && typeof imgOrUrl !== 'string') {
        finalData = await captureFullSizeMaster(imgOrUrl, jobId, quality);
      }

      if (!finalData) {
        const extracted = await extractFullResolutionAsset(imgOrUrl, quality);
        finalData = extracted.finalData;
        srcUrl = extracted.srcUrl || srcUrl;
      }

      // Candidate grid detection (multiple images in Imagen 3 responses)
      const grid = protocol.detectCandidateGrid ? protocol.detectCandidateGrid(document.body) : null;
      const candidates = grid && grid.urls && grid.urls.length > 0 ? grid.urls : undefined;

      const isBase64 = typeof finalData === 'string' && /^data:(image|video)\//.test(finalData);
      const retrievalMethod = isBase64 ? (animatedMode ? 'animated_raw' : 'in_page_converted') : 'raw_url_passed';

      reportProgress(jobId, 'payload_ready', isBase64 
        ? `Asset captured as Base64 Data URI (${Math.round(finalData.length / 1024)} KB). Dispatching...`
        : `Asset captured as direct URL. Dispatching for worker conversion...`
      );

      console.log(`[MythicFrame BEI] Captured Gemini image for job ${jobId} (format: ${isBase64 ? 'base64' : 'url'}, size: ${finalData.length})`);
      try {
        chrome.runtime.sendMessage({
          type: 'GENERATION_COMPLETED',
          data: {
            jobId,
            image: finalData,
            target: 'gemini',
            metadata: {
              srcUrl,
              width: width || 1024,
              height: height || 1024,
              candidates,
              retrievalMethod,
              imageFormat: isBase64 ? 'base64' : 'url',
              imageSize: finalData.length,
              conversationId: (protocol.extractConversationId ? protocol.extractConversationId(window.location.href) : null) || initialConversationId || null,
              messageId: (typeof imgOrUrl !== 'string' && imgOrUrl.closest)
                ? (imgOrUrl.closest('conversation-turn, model-response, [data-message-id]')?.getAttribute('data-message-id') || null)
                : null,
              chatName: extractActiveChatName(),
              chatUrl: window.location.href
            }
          }
        });
      } catch (err) {
        console.warn('[MythicFrame BEI] Message delivery notice:', err);
      }
    };

    const deliverVideo = async (vidOrUrl) => {
      if (imageDelivered || jobCancelled) return;
      imageDelivered = true;
      activeRunningJobId = null;
      activeCancelHandler = null;
      clearInterval(checkInterval);
      if (keepAlivePort) keepAlivePort.disconnect();

      reportProgress(jobId, 'capturing_video', 'Generated video detected! Extracting stream...');
      let finalUrl = (typeof vidOrUrl === 'string') ? vidOrUrl : (vidOrUrl.currentSrc || vidOrUrl.src || vidOrUrl.querySelector?.('source')?.src || '');

      if (finalUrl.startsWith('blob:')) {
        try {
          const resp = await fetch(finalUrl);
          const blob = await resp.blob();
          const reader = new FileReader();
          finalUrl = await new Promise((res) => {
            reader.onloadend = () => res(reader.result);
            reader.onerror = () => res(finalUrl);
            reader.readAsDataURL(blob);
          });
        } catch (e) {}
      }

      console.log(`[MythicFrame BEI] Captured Gemini video for job ${jobId}`);
      try {
        chrome.runtime.sendMessage({
          type: 'GENERATION_COMPLETED',
          data: {
            jobId,
            mediaType: 'video',
            video: finalUrl,
            image: finalUrl,
            target: 'gemini',
            metadata: {
              mediaType: 'video',
              srcUrl: finalUrl,
              chatUrl: window.location.href
            }
          }
        });
      } catch (err) {}
    };

    const deliverAudio = async (audOrUrl) => {
      if (imageDelivered || jobCancelled) return;
      imageDelivered = true;
      activeRunningJobId = null;
      activeCancelHandler = null;
      clearInterval(checkInterval);
      if (keepAlivePort) keepAlivePort.disconnect();

      reportProgress(jobId, 'capturing_audio', 'Generated audio detected! Extracting audio track...');
      let finalUrl = (typeof audOrUrl === 'string') ? audOrUrl : (audOrUrl.currentSrc || audOrUrl.src || audOrUrl.querySelector?.('source')?.src || '');

      if (finalUrl.startsWith('blob:')) {
        try {
          const resp = await fetch(finalUrl);
          const blob = await resp.blob();
          const reader = new FileReader();
          finalUrl = await new Promise((res) => {
            reader.onloadend = () => res(reader.result);
            reader.onerror = () => res(finalUrl);
            reader.readAsDataURL(blob);
          });
        } catch (e) {}
      }

      console.log(`[MythicFrame BEI] Captured Gemini audio for job ${jobId}`);
      try {
        chrome.runtime.sendMessage({
          type: 'GENERATION_COMPLETED',
          data: {
            jobId,
            mediaType: 'audio',
            audio: finalUrl,
            image: finalUrl,
            target: 'gemini',
            metadata: {
              mediaType: 'audio',
              srcUrl: finalUrl,
              chatUrl: window.location.href
            }
          }
        });
      } catch (err) {}
    };

    // GIF results render as <generated-video><img class="gif-image" src="blob:..."> (or a <video>).
    const GIF_SELECTOR = 'generated-video img.gif-image, generated-video img, generated-video video';
    const preExistingGifs = new Set(document.querySelectorAll(GIF_SELECTOR));
    for (const el of preExistingGifs) { const s = el.currentSrc || el.src; if (s) baselineGifSrcs.add(s); }
    // Only GIFs inside replies under THIS job's prompt count: Gemini re-renders older chats' GIFs as
    // new elements after new_chat / reset-session, and those were delivered as stale results.
    const ownGifs = () => {
      const replies = ownTurnResponses(Array.from(document.querySelectorAll('model-response, [data-test-id*="model-response"], div.response-container'))
        .filter(r => !r.closest('user-query, .user-query, .chat-input-container')));
      const out = [];
      for (const r of replies) {
        for (const el of r.querySelectorAll(GIF_SELECTOR)) {
          const src = el.currentSrc || el.src;
          if (src && !preExistingGifs.has(el) && !baselineGifSrcs.has(src) && !out.includes(el)) out.push(el);
        }
      }
      return out;
    };
    const checkInterval = setInterval(async () => {
      try {
        if (!imageDelivered && !jobCancelled && animatedMode) {
          const fresh = ownGifs();
          const el = fresh[fresh.length - 1];
          if (el && (el.tagName !== 'IMG' || el.complete)) {
            await deliverImage(el, el.naturalWidth || el.videoWidth || 640, el.naturalHeight || el.videoHeight || 360);
            return;
          }
        }
        if (imageDelivered || jobCancelled) {
          clearInterval(checkInterval);
          if (window.__MYTHIC_BEI_ACTIVE_INTERVAL__ === checkInterval) {
            window.__MYTHIC_BEI_ACTIVE_INTERVAL__ = null;
          }
          return;
        }

        const elapsed = Date.now() - startTime;
        const now = Date.now();

        // Heartbeat: Ping bridge every 3 seconds to keep WebSocket job timer alive
        if (now - lastHeartbeatTime >= 3000) {
          lastHeartbeatTime = now;
          const elapsedSec = Math.round(elapsed / 1000);
          reportProgress(jobId, 'generating', `Gemini is rendering image (${elapsedSec}s elapsed)...`);
        }

        const currentModelResponses = Array.from(document.querySelectorAll('model-response, message-content, [data-test-id*="model-response"], [data-test-id*="response"], .model-response-text, .response-container, conversation-turn'))
          .filter(r => !r.closest('user-query, .user-query, .chat-input-container'));

        // The input-box banner only counts when Gemini gave no reply at all (it can also appear right after a successful last image).
        const gotNewReply = currentModelResponses.some(r => !existingResponses.has(r));
        const limitReply = findLimitReply(existingResponses) || (!gotNewReply && elapsed > 4000 ? findComposerLimitBanner() : '');
        if (limitReply) {
          clearInterval(checkInterval);
          if (window.__MYTHIC_BEI_ACTIVE_INTERVAL__ === checkInterval) window.__MYTHIC_BEI_ACTIVE_INTERVAL__ = null;
          activeRunningJobId = null;
          activeCancelHandler = null;
          if (keepAlivePort) keepAlivePort.disconnect();
          clickStopButton();
          clearComposer();
          const limitMsg = `Gemini account limit reached: "${limitReply.substring(0, 200)}"`;
          console.warn(`[MythicFrame BEI] ${limitMsg}`);
          try {
            chrome.runtime.sendMessage({
              type: 'GENERATION_FAILED',
              data: { jobId, error: limitMsg, isRateLimited: true, limitKind: 'hard', limitText: limitReply.substring(0, 400) }
            });
          } catch (e) {}
          return;
        }

        const isActivelyGenerating = isGeminiActivelyGenerating();
        // Detect if stuck with no output:
        // 1. Elapsed > 180s and Gemini stopped generating without producing any response container
        // 2. OR elapsed exceeds timeoutMs (default 150s)
        // Gemini image jobs often show no response container for several minutes, so never call it stalled before the job timeout.
        const isStalledNoOutput = (elapsed > Math.max(180000, timeoutMs) && !isActivelyGenerating && currentModelResponses.length <= baselineResponseCount);
        const isTimedOut = elapsed > timeoutMs;

        if (isTimedOut || isStalledNoOutput) {
          // Gemini is still working: keep waiting. The server's own deadline cancels the job if it never
          // finishes. Stopping here and resending made duplicate images (edits often take > 150s).
          if (isActivelyGenerating && !isStalledNoOutput) {
            return;
          }

          // --- PRE-TIMEOUT CONVERSATION & MESSAGE DEEP SWEEP ---
          const finalConvId = (protocol.extractConversationId ? protocol.extractConversationId(window.location.href) : null) || initialConversationId;
          const allTurns = Array.from(document.querySelectorAll('conversation-turn, model-response, [data-test-id*="model-response"]'))
            .filter(r => !r.closest('user-query, .user-query, .chat-input-container'));

          // Inspect ONLY turns created strictly after baseline
          const candidateTurns = ownTurnResponses(allTurns);
          for (const turn of candidateTurns.reverse()) {
            const turnImgs = protocol.getAllImagesRecursively(turn);
            for (const cImg of turnImgs) {
              if (isUserAttachedImage(cImg)) continue;
              const cSrc = cImg.currentSrc || cImg.src;
              if (cSrc && (protocol.isGeneratedImage(cImg) || cSrc.includes('googleusercontent.com'))) {
                console.log(`[MythicFrame BEI] Caught generated image during sweep (Job: ${jobId}, Conv ID: ${finalConvId})!`);
                await deliverImage(cImg, cImg.naturalWidth || 1024, cImg.naturalHeight || 1024);
                return;
              }
            }
            const turnUrls = protocol.extractImageUrlsFromNode(turn);
            if (turnUrls && turnUrls.length > 0) {
              console.log(`[MythicFrame BEI] Caught generated image URL during sweep (Job: ${jobId}, Conv ID: ${finalConvId})!`);
              await deliverImage(turnUrls[0]);
              return;
            }
          }

          // AUTO-STOP & RETRY MECHANISM:
          // When stuck with no output or timeout, automatically stop response and retry in a clean composer
          // Disabled: resending the same prompt in this tab doubled the generation while the first one
          // could still finish. One attempt per job; failure goes back to the caller.
          if (false && retryCount < 1) {
            console.warn(`[MythicFrame BEI] Generation stuck with no output (${Math.round(elapsed / 1000)}s). Stopping response and auto-retrying...`);
            clearInterval(checkInterval);
            if (window.__MYTHIC_BEI_ACTIVE_INTERVAL__ === checkInterval) {
              window.__MYTHIC_BEI_ACTIVE_INTERVAL__ = null;
            }
            activeRunningJobId = null;
            activeCancelHandler = null;
            if (keepAlivePort) keepAlivePort.disconnect();

            clickStopButton();
            reportProgress(jobId, 'stopping_stuck', `Stuck with no output after ${Math.round(elapsed / 1000)}s. Stopped response; clearing composer and retrying (attempt 2/2)...`);
            await new Promise(r => setTimeout(r, 600));
            clearComposer();
            await new Promise(r => setTimeout(r, 500));

            return executePrompt(jobId, prompt, timeoutSeconds, images, quality, aspectRatio, modelQuality, retryCount + 1, chatSessionMode, mode);
          }

          let lastTurnMessageId = null;
          if (candidateTurns.length > 0) {
            const lastTurn = candidateTurns[0];
            lastTurnMessageId = lastTurn.getAttribute('data-message-id') || lastTurn.getAttribute('data-turn-id') || lastTurn.getAttribute('data-response-id') || lastTurn.id || null;
          }

          clearInterval(checkInterval);
          if (window.__MYTHIC_BEI_ACTIVE_INTERVAL__ === checkInterval) {
            window.__MYTHIC_BEI_ACTIVE_INTERVAL__ = null;
          }
          activeRunningJobId = null;
          activeCancelHandler = null;
          if (keepAlivePort) keepAlivePort.disconnect();
          clickStopButton();
          clearComposer();
          try {
            chrome.runtime.sendMessage({
              type: 'GENERATION_FAILED',
              data: {
                jobId,
                error: `Generation stuck with no output after ${Math.round(elapsed / 1000)}s in Gemini Web (attempt ${retryCount + 1}). Stopped response and cleared composer.`,
                conversationId: finalConvId,
                messageId: lastTurnMessageId
              }
            });
          } catch (e) {}
          return;
        }

        // Tier 1: Check ONLY model responses created for this turn (strictly > baselineResponseCount)

        const ownResponsesNow = ownTurnResponses(currentModelResponses);
        const latestResponse = ownResponsesNow.length > 0
          ? ownResponsesNow[ownResponsesNow.length - 1]
          : null;

        if (latestResponse) {
          // If Gemini is still actively generating the model response, wait for it to finish!
          if (isModelResponseGenerating(latestResponse) || isGeminiActivelyGenerating()) {
            return;
          }

          // 1A: First, check if latest model response already has a completed generated image
          const respImages = protocol.getAllImagesRecursively(latestResponse);
          for (const img of respImages) {
            if (isUserAttachedImage(img)) continue;
            const src = img.currentSrc || img.src;
            if (!src || existingImages.has(src)) continue;

            if (protocol.isGeneratedImage(img)) {
              const hasDimension = (img.naturalWidth > 120 || img.naturalHeight > 120);
              const isDirectCdnOrBlob = src && (src.includes('googleusercontent.com') || src.startsWith('blob:') || src.startsWith('data:image/'));
              if (hasDimension || isDirectCdnOrBlob || img.complete) {
                await deliverImage(img, img.naturalWidth || 1024, img.naturalHeight || 1024);
                return;
              }
            }
          }

          // 1B: Check for image collection / retrieval URLs strictly inside latest model response
          const respUrls = protocol.extractImageUrlsFromNode(latestResponse);
          for (const u of respUrls) {
            if (!existingUrls.has(u)) {
              await deliverImage(u);
              return;
            }
          }

          // 1C: Check for generated video in latest response
          const vidsInLatest = Array.from(latestResponse.querySelectorAll('video, [data-test-id*="video"] video')).filter(v => !v.closest('user-query, .user-query, .input-area'));
          for (const vid of vidsInLatest) {
            const vSrc = vid.currentSrc || vid.src || vid.querySelector('source')?.src;
            if (vSrc && !existingVideos.has(vSrc)) {
              await deliverVideo(vid);
              return;
            }
          }

          // 1D: Check for generated audio in latest response
          const audsInLatest = Array.from(latestResponse.querySelectorAll('audio, [data-test-id*="audio"] audio')).filter(a => !a.closest('user-query, .user-query, .input-area'));
          for (const aud of audsInLatest) {
            const aSrc = aud.currentSrc || aud.src || aud.querySelector('source')?.src;
            if (aSrc && !existingAudios.has(aSrc)) {
              await deliverAudio(aud);
              return;
            }
          }

          // If no media is rendered yet and Gemini is actively generating, wait for next tick
          if (isModelResponseGenerating(latestResponse)) {
            return;
          }
        }

        // Tier 2: Check all new images ONLY inside newly created model-response containers
        const newModelResponses = ownResponsesNow;
        for (const modelResp of newModelResponses) {
          if (isModelResponseGenerating(modelResp)) continue;
          const imagesInModel = protocol.getAllImagesRecursively(modelResp);
          for (const img of imagesInModel) {
            if (isUserAttachedImage(img)) continue;
            const src = img.currentSrc || img.src;
            if (!src || existingImages.has(src)) continue;

            if (protocol.isGeneratedImage(img)) {
              const hasDimension = (img.naturalWidth > 120 || img.naturalHeight > 120);
              const isDirectCdnOrBlob = src && (src.includes('googleusercontent.com') || src.startsWith('blob:') || src.startsWith('data:image/'));
              if (hasDimension || isDirectCdnOrBlob || img.complete) {
                await deliverImage(img, img.naturalWidth || 1024, img.naturalHeight || 1024);
                return;
              }
            }
          }
        }

        // Tier 2.5: Global High-Fidelity Sweep: Catch ANY new generated image or URL on document.body ONLY after generation is complete and a new response container exists
        // Fix 9 Dec: sweep only this turn's own responses, never the whole page: older chat images re-render with
        // new blob URLs and were being returned as "new" (an earlier game's picture came back for a new prompt).
        if (!isActivelyGenerating && currentModelResponses.length > baselineResponseCount && ownResponsesNow.length > 0) {
          const allNewImages = ownResponsesNow.flatMap(r => protocol.getAllImagesRecursively(r));
          for (const img of allNewImages) {
            if (isUserAttachedImage(img)) continue;
            const src = img.currentSrc || img.src;
            if (!src || existingImages.has(src)) continue;

            if (protocol.isGeneratedImage(img)) {
              const hasDimension = (img.naturalWidth > 120 || img.naturalHeight > 120);
              const isDirectCdnOrBlob = src && (src.includes('googleusercontent.com') || src.startsWith('blob:') || src.startsWith('data:image/'));
              if (hasDimension || isDirectCdnOrBlob || img.complete) {
                console.log(`[MythicFrame BEI] Caught newly generated image via global sweep (${src.substring(0, 60)}...)!`);
                await deliverImage(img, img.naturalWidth || 1024, img.naturalHeight || 1024);
                return;
              }
            }
          }

          const allNewUrls = ownResponsesNow.flatMap(r => protocol.extractImageUrlsFromNode(r));
          for (const u of allNewUrls) {
            if (!existingUrls.has(u)) {
              console.log(`[MythicFrame BEI] Caught newly generated image URL via global sweep (${u.substring(0, 60)}...)!`);
              await deliverImage(u);
              return;
            }
          }
        }

        // Tier 3: Cancellation, Refusal & Quota / Rate Limit Detection
        const allCurrentResponses = Array.from(
          document.querySelectorAll('model-response, message-content, div.response-container, [data-test-id*="response"]')
        ).filter(r => !r.closest('user-query, .user-query, .chat-input-container'));
        const newResponses = topQueries().length > 0
          ? ownTurnResponses(allCurrentResponses)
          : allCurrentResponses.filter(r => !existingResponses.has(r));
        const targetResponse = newResponses.length > 0 ? newResponses[newResponses.length - 1] : null;

        if (targetResponse) {
          const respText = (targetResponse.innerText || targetResponse.textContent || '').trim();
          if (respText.length > 5) {
            // A. User cancellation / stoppage phrase detection
            for (const pat of GEMINI_CANCELLATION_PATTERNS) {
              if (pat.test(respText)) {
                handleCancel(`Gemini Web response stopped: "${respText.substring(0, 100)}"`);
                return;
              }
            }

            // B. Subscription Tier Restriction Detection (e.g. Veo Video restricted to Gemini Advanced)
            for (const pat of GEMINI_TIER_RESTRICTION_PATTERNS) {
              if (pat.test(respText)) {
                activeRunningJobId = null;
                activeCancelHandler = null;
                clearInterval(checkInterval);
                if (keepAlivePort) keepAlivePort.disconnect();
                clickStopButton();
                clearComposer();
                const tierMsg = `TIER_RESTRICTION: ${respText.substring(0, 180)}. Video generation requires a Gemini Advanced account slot.`;
                console.warn(`[MythicFrame BEI] ${tierMsg}`);
                try {
                  chrome.runtime.sendMessage({
                    type: 'GENERATION_FAILED',
                    data: { jobId, error: tierMsg, isTierRestricted: true }
                  });
                } catch (e) {}
                return;
              }
            }

            // C. Quota / Rate Limit Detection
            for (const pat of GEMINI_RATE_LIMIT_PATTERNS) {
              if (pat.test(respText)) {
                activeRunningJobId = null;
                activeCancelHandler = null;
                clearInterval(checkInterval);
                if (keepAlivePort) keepAlivePort.disconnect();
                clickStopButton();
                clearComposer();
                const quotaMsg = `Gemini quota or rate limit exceeded: "${respText.substring(0, 160)}". Please switch account slot in the MythicFrame BEI dropdown.`;
                console.warn(`[MythicFrame BEI] ${quotaMsg}`);
                try {
                  chrome.runtime.sendMessage({
                    type: 'GENERATION_FAILED',
                    data: { jobId, error: quotaMsg, isRateLimited: true, limitText: respText.substring(0, 400) }
                  });
                } catch (e) {}
                return;
              }
            }

            // C. Refusal / Safety Policy Detection
            for (const pat of GEMINI_REFUSAL_PATTERNS) {
              if (pat.test(respText)) {
                activeRunningJobId = null;
                activeCancelHandler = null;
                clearInterval(checkInterval);
                if (keepAlivePort) keepAlivePort.disconnect();
                clickStopButton();
                clearComposer();
                const excerpt = respText.length > 200 ? respText.substring(0, 200) + '...' : respText;
                const refusalMsg = `Gemini declined generation: ${excerpt}`;
                console.warn(`[MythicFrame BEI] ${refusalMsg}`);
                try {
                  chrome.runtime.sendMessage({
                    type: 'GENERATION_FAILED',
                    data: { jobId, error: refusalMsg }
                  });
                } catch (e) {}
                return;
              }
            }

            // D. Unexpected Text Response Detection (Gemini completed turn with text instead of an image)
            if (elapsed > 12000 && !isGeminiActivelyGenerating()) {
              const hasProgress = targetResponse.querySelector('.loading, .shimmer, mat-progress-bar, mat-progress-spinner, [role="progressbar"]');
              if (!hasProgress) {
                const respImgs = protocol.getAllImagesRecursively(targetResponse).filter(img => !isUserAttachedImage(img));
                const hasImg = respImgs.some(img => protocol.isGeneratedImage(img));
                // Fix 9 Dec: Gemini shows "Create a reusable style from this image" / Edit chips under a FINISHED image.
                // If the reply holds a big picture that isGeneratedImage() missed, deliver it instead of failing on the chip text.
                const bigImgs = respImgs
                  .filter(img => { const s = img.currentSrc || img.src; return s && !existingImages.has(s) && Math.max(img.naturalWidth || 0, img.naturalHeight || 0) >= 256; })
                  .sort((a, b) => (b.naturalWidth * b.naturalHeight) - (a.naturalWidth * a.naturalHeight));
                if (!hasImg && bigImgs.length > 0) {
                  console.log('[MythicFrame BEI] Image reply had only chip text; delivering its largest image.');
                  await deliverImage(bigImgs[0], bigImgs[0].naturalWidth || 1024, bigImgs[0].naturalHeight || 1024);
                  return;
                }
                const imageChipText = /reusable style|from this image|edit image|download (full|image)|^\s*(here is|here's|here are)\b|\b(sheet|image|illustration|render|picture|artwork|screenshot)\b/i.test(respText); // 9 Dec: an announced image may load after its caption
                if (!hasImg && imageChipText && elapsed < 120000) {
                  return; // the image is still loading under its chips: keep polling
                }
                // GIF mode: "Your GIF is ready!" arrives before the <generated-video> element loads.
                // Keep polling (the GIF check at the top of the loop delivers it) instead of failing as text.
                if (animatedMode && (targetResponse.querySelector('generated-video') || /\b(gif|animation|animated|video|loop|clip)\b/i.test(respText)) && elapsed < 150000) {
                  return;
                }
                if (!hasImg) {
                  activeRunningJobId = null;
                  activeCancelHandler = null;
                  clearInterval(checkInterval);
                  if (keepAlivePort) keepAlivePort.disconnect();
                  clickStopButton();
                  clearComposer();
                  const excerpt = respText.length > 200 ? respText.substring(0, 200) + '...' : respText;
                  let domInfo = '';
                  if (animatedMode) {
                    // Diagnostic: what the reply actually holds, so the GIF selector can be fixed from one run.
                    try {
                      const media = Array.from(targetResponse.querySelectorAll('img, video, canvas, source, generated-video, [class*="gif" i], [class*="video" i]')).slice(0, 12)
                        .map(el => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}[${String(el.currentSrc || el.src || '').slice(0, 24)}]${el.closest('generated-video') ? '(in gv)' : ''}`);
                      const custom = Array.from(new Set(Array.from(targetResponse.querySelectorAll('*')).map(e => e.tagName.toLowerCase()).filter(t => t.includes('-')))).slice(0, 15);
                      domInfo = ` | DOM: media=${media.join(', ') || 'none'}; custom=${custom.join(',')}; ownTurnFound=${Boolean(findOwnQuery())}; elapsed=${Math.round(elapsed / 1000)}s`;
                    } catch (e) {}
                  }
                  const textNotice = `Gemini completed response with text instead of an image: "${excerpt}"${domInfo}`;
                  console.warn(`[MythicFrame BEI] ${textNotice}`);
                  try {
                    chrome.runtime.sendMessage({
                      type: 'GENERATION_FAILED',
                      data: { jobId, error: textNotice }
                    });
                  } catch (e) {}
                  return;
                }
              }
            }
          }
        }

        // Also check any alert dialogs or snackbars for rate limits
        const toasts = document.querySelectorAll('mat-snack-bar-container, [role="alert"], .notification-toast');
        for (const toast of toasts) {
          const toastText = (toast.innerText || toast.textContent || '').trim();
          if (toastText) {
            for (const pat of GEMINI_RATE_LIMIT_PATTERNS) {
              if (pat.test(toastText)) {
                activeRunningJobId = null;
                activeCancelHandler = null;
                clearInterval(checkInterval);
                if (keepAlivePort) keepAlivePort.disconnect();
                clickStopButton();
                clearComposer();
                const quotaMsg = `Gemini quota or rate limit exceeded: "${toastText}". Please switch account slot in the MythicFrame BEI dropdown.`;
                console.warn(`[MythicFrame BEI] ${quotaMsg}`);
                try {
                  chrome.runtime.sendMessage({
                    type: 'GENERATION_FAILED',
                    data: { jobId, error: quotaMsg, isRateLimited: true, limitText: toastText.substring(0, 400) }
                  });
                } catch (e) {}
                return;
              }
            }
          }
        }
      } catch (err) {
        console.error('[MythicFrame BEI] checkInterval non-fatal polling error:', err);
      }
    }, 1000);
  }

  function isSystemEmail(email) {
    const lower = (email || '').toLowerCase();
    return lower.includes('noreply') || 
           lower.includes('support@google.com') || 
           lower.includes('google-support') ||
           lower.includes('example.com');
  }

  function extractGoogleAccountEmail() {
    try {
      // 0. Direct instant extraction from window.WIZ_global_data
      if (typeof window.WIZ_global_data === 'object' && window.WIZ_global_data) {
        const direct = window.WIZ_global_data.oPEP7c;
        if (typeof direct === 'string' && direct.includes('@') && !isSystemEmail(direct)) {
          return direct;
        }
      }

      // 1. Any element with aria-label containing @
      const ariaEls = document.querySelectorAll("[aria-label*='@']");
      for (const el of ariaEls) {
        const text = el.getAttribute('aria-label') || '';
        const m = text.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        if (m && !isSystemEmail(m[1])) return m[1];
      }

      // 2. Any element with title containing @
      const titleEls = document.querySelectorAll("[title*='@']");
      for (const el of titleEls) {
        const text = el.getAttribute('title') || '';
        const m = text.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        if (m && !isSystemEmail(m[1])) return m[1];
      }

      // 3. Any element with data-identifier or data-email
      const dataEls = document.querySelectorAll("[data-identifier*='@'], [data-email*='@']");
      for (const el of dataEls) {
        const text = (el.getAttribute('data-identifier') || '') + ' ' + (el.getAttribute('data-email') || '');
        const m = text.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
        if (m && !isSystemEmail(m[1])) return m[1];
      }

      // 4. Any account button or avatar link (gb_d, SignOutOptions, accounts.google.com)
      const btns = document.querySelectorAll("a[href*='SignOutOptions'], a[href*='accounts.google.com'], a.gb_d, div.gb_d, button.gb_d, [role='button'][aria-expanded]");
      for (const el of btns) {
        let node = el;
        for (let d = 0; d < 4 && node; d++) {
          const str = (node.getAttribute('aria-label') || '') + ' ' +
                      (node.getAttribute('title') || '') + ' ' +
                      (node.getAttribute('alt') || '') + ' ' +
                      (node.innerText || '') + ' ' +
                      (node.textContent || '');
          const m = str.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
          if (m && !isSystemEmail(m[1])) return m[1];
          node = node.parentElement;
        }
      }

      // 5. Check window.WIZ_global_data
      if (window.WIZ_global_data && typeof window.WIZ_global_data === 'object') {
        for (const key of Object.keys(window.WIZ_global_data)) {
          const val = String(window.WIZ_global_data[key]);
          const match = val.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
          if (match && !isSystemEmail(match[1])) return match[1];
        }
      }

      // 6. Scan script tags
      const scripts = document.querySelectorAll("script:not([src])");
      for (const s of scripts) {
        const text = s.textContent || '';
        if (text.includes('@gmail.com')) {
          const m = text.match(/([a-zA-Z0-9._%+-]+@gmail\.com)/);
          if (m && !isSystemEmail(m[1])) return m[1];
        }
      }

      // 7. Full document HTML regex
      const html = document.documentElement ? document.documentElement.innerHTML : '';
      const htmlMatch = html.match(/([a-zA-Z0-9._%+-]+@gmail\.com)/);
      if (htmlMatch && !isSystemEmail(htmlMatch[1])) return htmlMatch[1];
    } catch (e) {}
    return "";
  }

  /**
   * 'signed_out' | 'signed_in' | 'unknown', independent of the page language. A signed-out Gemini page
   * still has a working input box, so only the Google bar tells: it links to ServiceLogin instead of the account.
   * 'unknown' (still loading, markup changed) must never disable an account.
   */
  function getGeminiAuthState() {
    try {
      const signIn = Array.from(document.querySelectorAll('a[href*="accounts.google.com/ServiceLogin"]')).some(a =>
        /[?&]continue=https?(:|%3A)(\/|%2F){2}gemini\.google\.com/i.test(a.getAttribute('href') || '') &&
        !a.closest('model-response, user-query, message-content'));
      const account = document.querySelector('a[href*="accounts.google.com/SignOutOptions"]');
      if (signIn && !account) return 'signed_out';
      if (account || extractGoogleAccountEmail()) return 'signed_in';
    } catch (e) {}
    return 'unknown';
  }

  async function executeTextPrompt(jobId, prompt, timeoutSeconds = 60, images = []) {
    let keepAlivePort = null;
    try {
      if (chrome.runtime && chrome.runtime.connect) {
        keepAlivePort = chrome.runtime.connect({ name: 'mythicframe-bei-keepalive' });
      }
    } catch (e) {}

    reportProgress(jobId, 'preparing', 'Preparing Gemini Web for text generation...');

    // 1. Remove "Create image" tag to ensure clean text mode!
    ensureTextMessageMode();
    clearComposer();

    let composer = await waitForComposer(15000);
    if (!composer) {
      reportFailed(jobId, 'Composer element not found in Gemini Web.');
      if (keepAlivePort) keepAlivePort.disconnect();
      return;
    }

    // Attach reference image(s) if provided for vision analysis!
    if (images && images.length > 0) {
      reportProgress(jobId, 'uploading_references', `Uploading reference image(s) for vision analysis (1/${images.length})...`);
      const maxUploadWait = Math.max((timeoutSeconds || 60) * 1000, 120000);
      await attachReferenceImages(images, composer, jobId, maxUploadWait);
      if (!(await ensureExactReferences(images, jobId))) {
        clearComposer();
        if (keepAlivePort) keepAlivePort.disconnect();
        reportFailed(jobId, 'Failed to upload reference image for vision analysis.');
        return;
      }
      await new Promise(r => setTimeout(r, 800));
      composer = getComposerElement() || composer;
      ensureTextMessageMode(); // Ensure image tag wasn't added by upload
    }

    // Record response count before sending prompt
    const initialResponsesCount = document.querySelectorAll('model-response, .message-content, [data-test-id*="model-response"]').length;

    // Set prompt text
    setComposerText(composer, prompt);
    await new Promise(r => setTimeout(r, 300));

    // Send prompt
    const sent = await submitComposer(composer);
    if (!sent) {
      reportFailed(jobId, 'Failed to click send button in Gemini Web.');
      if (keepAlivePort) keepAlivePort.disconnect();
      return;
    }

    reportProgress(jobId, 'generating_text', 'Gemini AI generating text...');

    // Poll for text response
    const startTime = Date.now();
    const timeoutMs = (timeoutSeconds || 60) * 1000;

    let textDelivered = false;

    const interval = setInterval(async () => {
      if (textDelivered) return;

      const elapsed = Date.now() - startTime;
      if (elapsed > timeoutMs) {
        clearInterval(interval);
        if (keepAlivePort) keepAlivePort.disconnect();
        reportFailed(jobId, 'Text generation timed out in browser tab.');
        return;
      }

      const allResponses = Array.from(document.querySelectorAll('model-response, .message-content, [data-test-id*="model-response"]'));
      if (allResponses.length > initialResponsesCount) {
        const latest = allResponses[allResponses.length - 1];
        const isGenerating = isModelResponseGenerating(latest);
        const text = (latest.innerText || latest.textContent || '').trim();

        if (!isGenerating && text.length > 5) {
          textDelivered = true;
          clearInterval(interval);
          if (keepAlivePort) keepAlivePort.disconnect();

          console.log(`[MythicFrame BEI] Captured text response for job ${jobId}`);
          try {
            chrome.runtime.sendMessage({
              type: 'TEXT_COMPLETED',
              data: {
                jobId,
                text,
                target: 'gemini'
              }
            });
          } catch (e) {}
        }
      }
    }, 400);
  }

  // Expose global execution methods so background worker can invoke directly via executeScript
  window.__MYTHIC_BEI_EXECUTE_PROMPT__ = executePrompt;
  window.__MYTHIC_BEI_EXECUTE_TEXT_PROMPT__ = executeTextPrompt;
  window.__MYTHIC_BEI_GET_EMAIL__ = extractGoogleAccountEmail;

  // CustomEvent listener for direct dispatch from executeScript
  window.addEventListener('__MYTHIC_BEI_EXECUTE_PROMPT__', (e) => {
    if (e.detail) {
      const { jobId, prompt, timeoutSeconds, images, quality, aspectRatio, modelQuality, chatSessionMode, mode, ownSnippet } = e.detail;
      executePrompt(jobId, prompt, timeoutSeconds, images, quality || 'ultra_original', aspectRatio || '1:1', modelQuality || 'auto', 0, chatSessionMode || 'same_chat', mode || 'image', ownSnippet || '');
    }
  });

  // Re-attach message listener safely to handle extension context reloads
  if (window.__MYTHIC_BEI_GEMINI_MSG_LISTENER__ && chrome.runtime && chrome.runtime.onMessage) {
    try {
      chrome.runtime.onMessage.removeListener(window.__MYTHIC_BEI_GEMINI_MSG_LISTENER__);
    } catch (e) {}
  }

  const messageListener = (request, sender, sendResponse) => {
    if (request.action === 'PING') {
      sendResponse({ pong: true, success: true });
      return true;
    }

    if (request.action === 'GET_AUTH_STATE') {
      sendResponse({ authState: getGeminiAuthState(), loadedAt: performance.timeOrigin });
      return true;
    }

    if (request.action === 'GET_TAB_INFO') {
      const email = extractGoogleAccountEmail();
      const slot = protocol.extractGeminiAccountSlot(window.location.href);
      const tierInfo = extractAccountTierAndCapabilities();
      sendResponse({
        success: true,
        target: 'gemini',
        email: email,
        accountSlot: slot,
        tier: tierInfo.tier,
        url: window.location.href,
        title: document.title,
        chatName: extractActiveChatName(),
        composerReady: Boolean(getComposerElement())
      });
      return true;
    }

    if (request.action === 'CAPTURE_DOM_SNAPSHOT') {
      const snapshot = captureGeminiDomSnapshot((request.data && request.data.reason) || 'manual');
      sendResponse({ success: Boolean(snapshot), snapshot });
      return true;
    }

    if (request.action === 'CHECK_SELECTOR_HEALTH') {
      const composerMatch = COMPOSER_SELECTORS.find(s => {
        try { return Boolean(document.querySelector(s)); } catch (e) { return false; }
      });
      const sendMatch = SEND_BUTTON_SELECTORS.find(s => {
        try { return Boolean(document.querySelector(s)); } catch (e) { return false; }
      });
      const uploadMatch = UPLOAD_BUTTON_SELECTORS.find(s => {
        try { return Boolean(document.querySelector(s)); } catch (e) { return false; }
      }) || (document.querySelector("input[type='file']") ? "input[type='file']" : null);

      const hasImages = protocol.getAllImagesRecursively ? protocol.getAllImagesRecursively(document.body).some(img => protocol.isGeneratedImage(img)) : false;
      const editorDialog = document.querySelector('[role="dialog"]:has(canvas), mat-dialog-container:has(canvas), .lightbox-container, .image-editor-container');
      const editorCanvas = editorDialog ? editorDialog.querySelector('canvas') : null;

      sendResponse({
        success: true,
        target: 'gemini',
        selectors: {
          composer: { ok: Boolean(composerMatch), selector: composerMatch || 'NOT FOUND' },
          sendButton: { ok: Boolean(sendMatch), selector: sendMatch || 'NOT FOUND' },
          uploadTrigger: { ok: Boolean(uploadMatch), selector: uploadMatch || 'NOT FOUND' },
          imageOutput: { ok: hasImages, count: hasImages ? 1 : 0 },
          nanoBananaEditor: { ok: Boolean(editorDialog), hasCanvas: Boolean(editorCanvas) }
        }
      });
      return true;
    }

    if (request.action === 'EDITOR_ACTION') {
      executeEditorAction(request.data || {});
      sendResponse({ success: true, started: true });
      return true;
    }

    if (request.action === 'EXECUTE_PROMPT') {
      const { jobId, prompt, timeoutSeconds, images, quality, aspectRatio, modelQuality, chatSessionMode, mode, ownSnippet, resolution, format } = request.data || {};
      if (!contextAlive()) { sendResponse({ success: false, error: 'orphaned content script' }); return true; }
      if (jobId) pageJobExtras.set(jobId, { resolution: resolution || null, format: format || null });
      // Another job is still running in this tab (e.g. two AI clients sent jobs to the same account).
      // Running both at once made them fight over the composer and navigation. Wait for it to finish.
      if (activeRunningJobId && activeRunningJobId !== jobId) {
        const waitingFor = activeRunningJobId;
        console.warn(`[MythicFrame BEI] Job ${jobId} arrived while job ${waitingFor} is running in this tab; queued until it finishes.`);
        reportProgress(jobId, 'queued', `Waiting for job ${waitingFor} to finish in this tab...`);
        (async () => {
          const start = Date.now();
          while (activeRunningJobId && activeRunningJobId !== jobId && Date.now() - start < 20 * 60 * 1000) {
            await new Promise(r => setTimeout(r, 1000));
            if (!contextAlive()) return;
            if ((Date.now() - start) % 15000 < 1000) reportProgress(jobId, 'queued', `Still waiting for job ${waitingFor} to finish in this tab...`);
          }
          await new Promise(r => setTimeout(r, 1500));
          executePrompt(jobId, prompt, timeoutSeconds, images, quality || 'ultra_original', aspectRatio || '1:1', modelQuality || 'auto', 0, chatSessionMode || 'same_chat', mode || 'image', ownSnippet || '');
        })();
        sendResponse({ success: true, started: false, queued: true });
        return true;
      }
      executePrompt(jobId, prompt, timeoutSeconds, images, quality || 'ultra_original', aspectRatio || '1:1', modelQuality || 'auto', 0, chatSessionMode || 'same_chat', mode || 'image', ownSnippet || '');
      sendResponse({ success: true, started: true });
      return true;
    }

    if (request.action === 'PAGE_VISIBILITY') {
      // Isolated world: sees the real state (page_visibility.js only spoofs the MAIN world).
      sendResponse({ success: true, state: document.visibilityState });
      return true;
    }

    if (request.action === 'JOB_STATUS') {
      const { jobId } = request.data || {};
      sendResponse({ success: true, running: Boolean(jobId) && activeRunningJobId === jobId, activeJobId: activeRunningJobId });
      return true;
    }

    if (request.action === 'RECOVER_JOB') {
      const { jobId, prompt, chatUrl, quality, aspectRatio, modelQuality, images = [] } = request.data || {};
      if (!contextAlive()) { sendResponse({ success: false }); return true; }
      handleJobRecovery(jobId, prompt, chatUrl, quality || 'ultra_original', aspectRatio || '1:1', modelQuality || 'auto', images);
      sendResponse({ success: true, recovering: true });
      return true;
    }

    if (request.action === 'EXECUTE_TEXT_PROMPT') {
      const { jobId, prompt, timeoutSeconds } = request.data || {};
      executeTextPrompt(jobId, prompt, timeoutSeconds);
      sendResponse({ success: true, started: true });
      return true;
    }

    if (request.action === 'EXTRACT_LIBRARY_ASSETS') {
      (async () => {
        try {
          // If on /library, switch to Media tab if available
          const mediaTab = Array.from(document.querySelectorAll('button, [role="tab"], a, mat-chip, .filter-chip')).find(el => {
            const t = (el.textContent || '').trim().toLowerCase();
            const a = (el.getAttribute('aria-label') || '').toLowerCase();
            return t.includes('media') || t.includes('Ø§Ù„ÙˆØ³Ø§Ø¦Ø·') || a.includes('media') || a.includes('Ø§Ù„ÙˆØ³Ø§Ø¦Ø·');
          });
          if (mediaTab && mediaTab.getAttribute('aria-selected') !== 'true') {
            try {
              mediaTab.click();
              await new Promise(r => setTimeout(r, 600));
            } catch (e) {}
          }

          const imgs = protocol.getAllImagesRecursively(document.body);
          const seen = new Set();
          const assets = [];
          for (const img of imgs) {
            const src = img.src || img.getAttribute('data-src') || '';
            if (!src || (!protocol.isGeneratedImage(img) && !src.includes('googleusercontent.com'))) continue;
            // Skip small avatars or icons
            if (src.includes('/a/') || src.includes('=s32') || src.includes('=s64') || src.includes('=s96')) continue;
            if (seen.has(src)) continue;
            seen.add(src);

            const highResUrl = protocol.getHighResImageUrl(src);
            const alt = img.alt || img.getAttribute('aria-label') || '';
            assets.push({
              src,
              highResUrl,
              alt,
              timestamp: Date.now()
            });
            if (assets.length >= (request.data?.limit || 20)) break;
          }
          sendResponse({ success: true, assets, count: assets.length });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (request.action === 'VERIFY_AND_HARVEST_IMAGE') {
      (async () => {
        try {
          ensureBackgroundCpuAwake();
          const stopBtn = document.querySelector("button[aria-label*='Stop' i], button[aria-label*='Ø¥ÙŠÙ‚Ø§Ù' i], button[data-tooltip*='Stop' i]");
          const hasProgressBar = Boolean(document.querySelector('.loading, .shimmer, mat-progress-bar, mat-progress-spinner, [role="progressbar"]'));
          const isGenerating = Boolean(stopBtn || hasProgressBar);

          // Harvest from latest model turn
          const candidates = [];
          const modelResponses = Array.from(document.querySelectorAll('model-response, [data-test-id*="model-response"]'))
            .filter(r => !r.closest('user-query, .user-query, .chat-input-container'));
          if (modelResponses.length > 0) {
            const latestTurn = modelResponses[modelResponses.length - 1];
            const imgs = protocol.getAllImagesRecursively ? protocol.getAllImagesRecursively(latestTurn) : Array.from(latestTurn.querySelectorAll('img'));
            for (let i = imgs.length - 1; i >= 0; i--) {
              const img = imgs[i];
              if (isUserAttachedImage(img)) continue;
              const src = img.src || img.getAttribute('data-src') || '';
              if (!src) continue;
              if (src.includes('/a/') || src.includes('=s32') || src.includes('=s64') || src.includes('=s96')) continue;
              if (protocol.isGeneratedImage && protocol.isGeneratedImage(img)) {
                const highResUrl = protocol.getHighResImageUrl ? protocol.getHighResImageUrl(src) : src;
                const base64 = protocol.imageToBase64 ? await protocol.imageToBase64(img).catch(() => null) : null;
                candidates.push({
                  src,
                  highResUrl,
                  base64: base64 || src,
                  alt: img.alt || img.getAttribute('aria-label') || '',
                  width: img.naturalWidth || 1024,
                  height: img.naturalHeight || 1024,
                  jobId: activeRunningJobId || 'harvested'
                });
                break; // Take the latest generated image from active turn
              }
            }
          }

          sendResponse({
            success: true,
            isGenerating,
            hasImage: candidates.length > 0,
            image: candidates[0] || null,
            target: 'gemini',
            url: window.location.href,
            title: document.title
          });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (request.action === 'CANCEL_GENERATION' || request.action === 'CLEAR_COMPOSER') {
      // A dropped/cancelled job must stop even while it is still uploading (no cancel handler yet);
      // otherwise it kept running, sent its prompt, and blocked the next job in this tab.
      const cj = request.data && request.data.jobId;
      if (cj) {
        cancelledInPage.add(cj);
        if (activeRunningJobId === cj) activeRunningJobId = null;
        if (recoveringJobId === cj) recoveringJobId = null;
      }
      clickStopButton();
      if (typeof activeCancelHandler === 'function') {
        activeCancelHandler('Cancelled from MythicFrame Studio');
      } else {
        clearComposer();
      }
      sendResponse({ success: true, cleared: true, stopped: true });
      return true;
    }
  };

  // ============================================================================
  // NANO BANANA 3 INTERACTIVE EDITOR AUTOMATION (OPT-IN)
  // ============================================================================
  function findEditorDialog() {
    const candidates = Array.from(document.querySelectorAll(
      '[role="dialog"], mat-dialog-container, .cdk-overlay-pane, .lightbox-container, .full-size-preview, .image-editor-container, [class*="editor" i]'
    ));
    const dialogMatch = candidates.find(el => {
      if (el.offsetWidth < 250 || el.offsetHeight < 250) return false;
      return Boolean(el.querySelector('canvas')) || (Boolean(el.querySelector('img')) && !el.closest('model-response, .response-container'));
    });
    if (dialogMatch) return dialogMatch;

    // Fallback: Gemini Nano Banana 3 editor often mounts a full-screen <canvas> outside role="dialog"
    const bigCanvas = Array.from(document.querySelectorAll('canvas')).find(c => c.offsetWidth > 250 && c.offsetHeight > 250);
    if (bigCanvas) {
      return bigCanvas.closest('[class*="overlay" i], [class*="editor" i], [class*="modal" i], [class*="viewer" i], main, div') || bigCanvas.parentElement;
    }
    return null;
  }

  async function waitForImageAnalysisComplete(timeoutMs = 35000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const dialog = findEditorDialog() || document.body;
      const text = (dialog.innerText || dialog.textContent || '').toLowerCase();
      const isAnalyzingText = text.includes('analyzing your image') || text.includes('analyzing image');
      const hasSpinner = Boolean(dialog.querySelector('mat-progress-bar, mat-progress-spinner, [role="progressbar"], .shimmer'));
      if (!isAnalyzingText && !hasSpinner) {
        await new Promise(r => setTimeout(r, 400));
        return true;
      }
      await new Promise(r => setTimeout(r, 500));
    }
    return false;
  }

  async function openNanoBananaEditor(imgEl) {
    let dialog = findEditorDialog();
    if (dialog) return dialog;
    if (!imgEl) return null;

    // Trigger hover events so Gemini renders/reveals the "Edit" overlay button
    const container = imgEl.closest('single-image, generated-image, image-element, model-response, .response-container, .attachment-preview, figure') || imgEl.parentElement;
    try {
      [imgEl, container].filter(Boolean).forEach(el => {
        el.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
        el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
    } catch (e) {}
    await new Promise(r => setTimeout(r, 250));

    const editBtn = container ? Array.from(container.querySelectorAll('button, [role="button"]')).find(b => {
      if (isInsideNavigationOrSidebar(b)) return false;
      const txt = (b.textContent || '').trim().toLowerCase();
      const aria = (b.getAttribute('aria-label') || '').toLowerCase();
      const tip = (b.getAttribute('mattooltip') || '').toLowerCase();
      return txt === 'edit' || aria.includes('edit image') || aria === 'edit' || tip === 'edit';
    }) : null;

    if (editBtn) {
      editBtn.click();
      const start = Date.now();
      while (Date.now() - start < 6000) {
        dialog = findEditorDialog();
        if (dialog) return dialog;
        await new Promise(r => setTimeout(r, 250));
      }
    }

    // Fallback: click the image itself
    const clickTarget = imgEl.closest('button, [role="button"], a') || imgEl;
    clickTarget.click();
    const start2 = Date.now();
    while (Date.now() - start2 < 6000) {
      dialog = findEditorDialog();
      if (dialog) return dialog;
      await new Promise(r => setTimeout(r, 250));
    }
    return null;
  }

  function selectEditorTool(dialog, toolName) {
    if (!dialog) return false;
    const buttons = Array.from(dialog.querySelectorAll('button, [role="button"]')).filter(b => b.offsetWidth > 0 && b.offsetHeight > 0);
    const patterns = {
      prompt: /banana|prompt|edit|create|text/i,
      brush: /brush|draw|paint|doodle|sketch|mask|inpaint/i,
      isolate: /select|isolate|object|analyze|segment|magic|wand/i,
      layers: /layer|split|stack|decompose|frame/i,
      effects: /effect|sparkle|filter|style|recolor/i
    };
    const fallbackIdx = { prompt: 0, brush: 1, isolate: 2, layers: 3, effects: 4 };
    const rx = patterns[toolName];
    let targetBtn = rx ? buttons.find(b => {
      const meta = [
        b.getAttribute('aria-label') || '',
        b.getAttribute('mattooltip') || '',
        b.getAttribute('title') || '',
        b.textContent || ''
      ].join(' ');
      return rx.test(meta);
    }) : null;

    if (!targetBtn) {
      // Fallback: left-rail vertical toolbar buttons (exclude top-right close/undo/redo/more)
      const leftRailBtns = buttons.filter(b => {
        const rect = b.getBoundingClientRect();
        const dRect = dialog.getBoundingClientRect();
        return (rect.left - dRect.left) < Math.min(140, dRect.width * 0.2) && (rect.top - dRect.top) > 60;
      });
      const idx = fallbackIdx[toolName];
      if (typeof idx === 'number' && leftRailBtns[idx]) {
        targetBtn = leftRailBtns[idx];
      }
    }

    if (targetBtn) {
      targetBtn.click();
      return true;
    }
    return false;
  }

  function dispatchCanvasStroke(targetEl, normalizedPoints) {
    if (!targetEl || !Array.isArray(normalizedPoints) || normalizedPoints.length === 0) return;
    const rect = targetEl.getBoundingClientRect();
    const toClient = (pt) => ({
      x: rect.left + Math.max(0, Math.min(1, pt.x)) * rect.width,
      y: rect.top + Math.max(0, Math.min(1, pt.y)) * rect.height
    });
    const first = toClient(normalizedPoints[0]);
    const fire = (type, client) => {
      targetEl.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, clientX: client.x, clientY: client.y, pointerId: 1, pointerType: 'mouse', buttons: type === 'pointerup' ? 0 : 1
      }));
      const mouseType = type.replace('pointer', 'mouse');
      targetEl.dispatchEvent(new MouseEvent(mouseType, {
        bubbles: true, cancelable: true, clientX: client.x, clientY: client.y, buttons: type === 'pointerup' ? 0 : 1
      }));
    };
    fire('pointerdown', first);
    for (let i = 1; i < normalizedPoints.length; i++) {
      fire('pointermove', toClient(normalizedPoints[i]));
    }
    fire('pointerup', toClient(normalizedPoints[normalizedPoints.length - 1]));
  }

  async function executeEditorAction(data = {}) {
    const {
      jobId,
      action = 'isolate_object',
      prompt = '',
      images = [],
      coordinates = null,
      maskStrokes = [],
      hexColor = '',
      timeoutSeconds = 180
    } = data;

    if (!jobId) return;
    activeRunningJobId = jobId;
    const startedAt = Date.now();
    const timeoutMs = (timeoutSeconds || 180) * 1000;

    const fail = (errMsg) => {
      if (activeRunningJobId === jobId) activeRunningJobId = null;
      try {
        chrome.runtime.sendMessage({ type: 'GENERATION_FAILED', data: { jobId, error: errMsg } });
      } catch (e) {}
    };

    try {
      reportProgress(jobId, 'editor_init', `Starting Nano Banana 3 editor action (${action})...`);

      // 1. Locate target image (either attach or use latest image in active chat)
      let targetImg = null;
      if (Array.isArray(images) && images.length > 0) {
        const composer = await waitForComposer(10000);
        if (composer) {
          clearOldAttachments();
          await attachReferenceImages(images, composer, jobId, 60000);
          if (await waitForAttachedImages(images.length, 5000, jobId) > images.length) await removeDuplicateReferences(images.length, jobId);
          await new Promise(r => setTimeout(r, 800));
          const thumbs = Array.from(document.querySelectorAll('.chat-input-container img, .attachment-preview img, [data-test-id*="image"] img'));
          targetImg = thumbs[thumbs.length - 1] || null;
        }
      }
      if (!targetImg) {
        const allImgs = (protocol.getAllImagesRecursively ? protocol.getAllImagesRecursively(document.body) : Array.from(document.querySelectorAll('img')))
          .filter(img => protocol.isGeneratedImage(img) && img.naturalWidth > 120);
        targetImg = allImgs[allImgs.length - 1] || null;
      }
      if (!targetImg) {
        return fail('No target image found in active Gemini chat or attachment to open in Nano Banana 3 editor.');
      }

      // 2. Open Nano Banana 3 interactive editor & wait for "Analyzing your image..."
      reportProgress(jobId, 'editor_open', 'Opening Nano Banana 3 interactive editor...');
      const dialog = await openNanoBananaEditor(targetImg);
      if (!dialog) {
        return fail('Could not open Nano Banana 3 editor dialog on Gemini Web.');
      }

      reportProgress(jobId, 'editor_analyzing', 'Waiting for Gemini "Analyzing your image..." segmentation...');
      await waitForImageAnalysisComplete(Math.min(45000, timeoutMs / 2));

      const canvasEl = Array.from(dialog.querySelectorAll('canvas')).sort((a, b) => (b.width * b.height) - (a.width * a.height))[0]
        || dialog.querySelector('img');

      // 3. Select tool & perform interaction
      if (action === 'brush_edit') {
        selectEditorTool(dialog, 'brush');
        await new Promise(r => setTimeout(r, 300));
        if (Array.isArray(maskStrokes)) {
          for (const stroke of maskStrokes) {
            dispatchCanvasStroke(canvasEl, stroke);
          }
        }
      } else if (action === 'split_layers') {
        selectEditorTool(dialog, 'layers');
        await new Promise(r => setTimeout(r, 500));
      } else if (action === 'transparent_cutout') {
        selectEditorTool(dialog, 'isolate');
        await new Promise(r => setTimeout(r, 400));
      } else {
        selectEditorTool(dialog, 'isolate');
        await new Promise(r => setTimeout(r, 300));
        if (coordinates && typeof coordinates.x === 'number' && typeof coordinates.y === 'number') {
          dispatchCanvasStroke(canvasEl, [coordinates]);
          await new Promise(r => setTimeout(r, 400));
        }
      }

      // 4. Submit edit prompt inside editor (if prompt or hexColor provided)
      const fullEditPrompt = [
        prompt,
        hexColor ? `Use exact color ${hexColor}.` : '',
        action === 'transparent_cutout' && !prompt ? 'Isolate the main subject on a completely transparent background.' : ''
      ].filter(Boolean).join(' ').trim();

      if (fullEditPrompt) {
        reportProgress(jobId, 'editor_prompt', `Applying Nano Banana 3 edit: "${fullEditPrompt.slice(0, 80)}..."`);
        const editorInput = dialog.querySelector('textarea, [contenteditable="true"], input[type="text"]');
        if (editorInput) {
          setComposerText(editorInput, fullEditPrompt);
          await new Promise(r => setTimeout(r, 250));
          const submitBtn = dialog.querySelector('button[aria-label*="Send" i], button[aria-label*="Apply" i], button[aria-label*="Generate" i], button[type="submit"]');
          if (submitBtn && !submitBtn.disabled) {
            submitBtn.click();
          } else {
            editorInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
          }
          await waitForImageAnalysisComplete(Math.max(15000, timeoutMs - (Date.now() - startedAt)));
        }
      }

      // 5. Harvest output image
      reportProgress(jobId, 'editor_harvest', 'Capturing edited Nano Banana 3 asset...');
      const updatedImg = dialog.querySelector('img') || targetImg;
      let imageData = await captureFullSizeMaster(updatedImg, jobId, 'ultra_original');
      if (!imageData && canvasEl && typeof canvasEl.toDataURL === 'function') {
        try { imageData = canvasEl.toDataURL('image/png'); } catch (e) {}
      }
      if (!imageData) {
        const res = await extractFullResolutionAsset(updatedImg, 'ultra_original');
        imageData = res.finalData;
      }

      if (!imageData) {
        return fail('Nano Banana 3 editor completed but no image output could be captured.');
      }

      if (activeRunningJobId === jobId) activeRunningJobId = null;
      chrome.runtime.sendMessage({
        type: 'GENERATION_COMPLETE',
        data: {
          jobId,
          image: imageData,
          metadata: {
            target: 'gemini',
            editorAction: action,
            chatName: extractActiveChatName(),
            email: extractGoogleAccountEmail(),
            elapsedMs: Date.now() - startedAt
          }
        }
      });
    } catch (err) {
      fail(err?.message || String(err));
    }
  }

  window.__MYTHIC_BEI_CLEAR_COMPOSER__ = clearComposer;
  window.__MYTHIC_BEI_CLICK_STOP_BUTTON__ = clickStopButton;
  window.__MYTHIC_BEI_CANCEL__ = () => {
    clickStopButton();
    if (typeof activeCancelHandler === 'function') {
      activeCancelHandler('Cancelled from MythicFrame Studio');
    } else {
      clearComposer();
    }
  };

  try {
    if (chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener(messageListener);
      window.__MYTHIC_BEI_GEMINI_MSG_LISTENER__ = messageListener;
    }
  } catch (err) {
    console.warn('[MythicFrame BEI] Could not bind onMessage listener:', err);
  }

  // Proactively extract and announce logged-in email to background worker
  function announceTabEmail() {
    try {
      const slot = protocol.extractGeminiAccountSlot(window.location.href);
      const authState = getGeminiAuthState();
      if (authState !== 'unknown' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ type: 'TAB_AUTH_STATE', data: { accountSlot: slot, authState, loadedAt: performance.timeOrigin } }, () => { void chrome.runtime.lastError; });
      }
      if (authState === 'signed_out') return;
      const email = extractGoogleAccountEmail();
      if (email && !isSystemEmail(email) && chrome.runtime && chrome.runtime.sendMessage) {
        const tierInfo = extractAccountTierAndCapabilities();
        chrome.runtime.sendMessage({
          type: 'TAB_INFO_PROACTIVE',
          data: {
            target: 'gemini',
            email,
            accountSlot: slot,
            tier: tierInfo.tier,
            capabilities: tierInfo.capabilities,
            url: window.location.href
          }
        }, () => {});
      }
    } catch (e) {}
  }

  // Announce immediately and retry after DOM elements hydrate
  setTimeout(announceTabEmail, 500);
  setTimeout(announceTabEmail, 2000);
  setTimeout(announceTabEmail, 5000);
  setTimeout(announceTabEmail, 12000); // late re-check: the Upgrade button / PRO badge hydrate late
})();
