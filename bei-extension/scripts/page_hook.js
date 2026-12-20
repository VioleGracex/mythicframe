// MythicFrame BEI — MAIN-world page hook.
// Gemini renders the full-size (2K) master only when its native Download runs, then
// saves it via a page-side blob: download that the extension background cannot fetch.
// This hook (injected into the page's own JS context) captures that Blob and hands the
// bytes to the isolated content script via window.postMessage. Armed only during a
// capture window so it never touches unrelated blobs.
(() => {
  if (window.__MYTHIC_BEI_PAGE_HOOK__) return;
  window.__MYTHIC_BEI_PAGE_HOOK__ = true;

  let armed = false;
  let captured = false;

  function post(dataUrl) {
    try { window.postMessage({ source: 'MYTHIC_BEI_PAGE', type: 'FULLSIZE_CAPTURE', dataUrl }, '*'); } catch (e) {}
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve) => {
      try {
        const fr = new FileReader();
        fr.onload = () => resolve(typeof fr.result === 'string' ? fr.result : '');
        fr.onerror = () => resolve('');
        fr.readAsDataURL(blob);
      } catch (e) { resolve(''); }
    });
  }

  function maybeCapture(blob) {
    if (!armed || !(blob instanceof Blob)) return;
    if (!/^image\//i.test(blob.type) && blob.size < 150000) return;
    if (/webp/i.test(blob.type)) return; // WebP = on-page preview, never the full-size PNG master
    blobToDataUrl(blob).then((d) => {
      if (!d || !d.startsWith('data:image')) return;
      if (d.length > 700000) captured = true; // large enough to be the master, not a preview
      if (d.length > 300000) post(d);
    });
  }

  // Navigation trace: who moves the tab to another chat during a job (Gemini router, a click, our code).
  let lastClick = null;
  document.addEventListener('click', (e) => {
    try {
      const el = e.target && e.target.closest ? (e.target.closest('a, button, [role="button"], [role="link"]') || e.target) : e.target;
      lastClick = {
        at: Date.now(), trusted: e.isTrusted,
        tag: el && el.tagName, href: el && el.getAttribute && el.getAttribute('href'),
        label: el && ((el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('data-test-id'))) || (el.textContent || '').trim().slice(0, 60))
      };
    } catch (err) {}
  }, true);
  const traceNav = (kind, url) => {
    try {
      const to = new URL(String(url || location.href), location.href).pathname;
      if (to === location.pathname) return;
      const stack = (new Error().stack || '').split('\n').slice(2, 9).map(l => l.trim()).join(' <- ');
      window.postMessage({ source: 'MYTHIC_BEI_PAGE', type: 'NAV_TRACE', kind, from: location.pathname, to, stack,
        lastClick: lastClick && (Date.now() - lastClick.at < 5000) ? lastClick : null }, '*');
    } catch (err) {}
  };
  const origPush = history.pushState, origReplace = history.replaceState;
  history.pushState = function (st, t, url) { traceNav('pushState', url); return origPush.apply(this, arguments); };
  history.replaceState = function (st, t, url) { traceNav('replaceState', url); return origReplace.apply(this, arguments); };
  window.addEventListener('popstate', () => {
    window.postMessage({ source: 'MYTHIC_BEI_PAGE', type: 'NAV_TRACE', kind: 'popstate', from: '(previous)', to: location.pathname, stack: '', lastClick }, '*');
  });

  let suppressFilePicker = false;
  const origFileInputClick = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function (...args) {
    if (suppressFilePicker && this.type === 'file') {
      console.log('[MythicFrame BEI PageHook] Prevented native file picker open dialog.');
      return;
    }
    return origFileInputClick.apply(this, args);
  };

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'MYTHIC_BEI_CONTENT') return;
    if (e.data.type === 'ARM_FULLSIZE') { armed = true; captured = false; }
    else if (e.data.type === 'DISARM_FULLSIZE') { armed = false; }
    else if (e.data.type === 'ARM_SUPPRESS_FILE_PICKER') { suppressFilePicker = true; }
    else if (e.data.type === 'DISARM_SUPPRESS_FILE_PICKER') { suppressFilePicker = false; }
  });

  // Capture the exact Blob Gemini builds for the full-size download.
  const origCreate = URL.createObjectURL.bind(URL);
  URL.createObjectURL = function (obj) {
    try { maybeCapture(obj); } catch (e) {}
    return origCreate(obj);
  };

  // Backup net: capture the full-size image response fetched during the download.
  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (...args) {
      const p = origFetch.apply(this, args);
      if (armed) {
        p.then((res) => {
          try {
            const u = (res && res.url) || (typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url)) || '';
            if (/googleusercontent\.com|gstatic\.com/i.test(u)) res.clone().blob().then(maybeCapture).catch(() => {});
          } catch (e) {}
        }).catch(() => {});
      }
      return p;
    };
  }

  // Once we have the master bytes, suppress the duplicate Chrome download of that blob.
  document.addEventListener('click', (e) => {
    if (!armed || !captured) return;
    try {
      const a = e.target && e.target.closest && e.target.closest('a[download]');
      if (a && /^blob:/i.test(a.getAttribute('href') || a.href || '')) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    } catch (err) {}
  }, true);
})();
