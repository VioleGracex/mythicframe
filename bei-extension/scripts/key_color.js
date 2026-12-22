/**
 * Key color picker for cutouts: which flat background color is easiest to remove for this subject, and why.
 * One file for the extension worker, the web app and the MCP server (src/utils/keyColor.ts wraps it).
 * Order: explicit choice > colors measured in the reference images > color words in the prompt > green.
 */
(() => {
  const NAMES = {
    white: '#FFFFFF', black: '#000000', green: '#00FF00', blue: '#0000FF', magenta: '#FF00FF', fuchsia: '#FF00FF', pink: '#FF00FF',
    red: '#FF0000', cyan: '#00FFFF', yellow: '#FFFF00', grey: '#808080', gray: '#808080',
  };
  const LABELS = {
    '#FFFFFF': 'WHITE', '#000000': 'BLACK', '#00FF00': 'GREEN', '#FF00FF': 'MAGENTA', '#0000FF': 'BLUE',
    '#FF0000': 'RED', '#00FFFF': 'CYAN', '#FFFF00': 'YELLOW', '#808080': 'GREY',
  };
  /** In order of preference. full = hue distance that counts as the same color, none = distance that is safe. */
  const CANDIDATES = [
    { hex: '#00FF00', hue: 120, full: 30, none: 90 },
    { hex: '#0000FF', hue: 240, full: 40, none: 80 },
    { hex: '#FF00FF', hue: 300, full: 30, none: 65 },
  ];
  const OK_SCORE = 0.0135;  // less than this share of the subject: small details, still easy to key
  const WARN_SCORE = 0.08;
  const TEXT_WEIGHT = 0.1;  // one color word counts like 10% of the subject

  const WORDS = [
    { name: 'green', hue: 120, re: /\b(green|emerald|jade|lime|olive|moss|mint|leaf|leaves|leafy|toxic|poison|goblin|orc)\b/gi },
    { name: 'teal', hue: 170, re: /\b(teal|turquoise|aqua|cyan)\b/gi },
    { name: 'gold', hue: 45, re: /\b(gold|golden|yellow|amber|brass|blonde?)\b/gi },
    { name: 'blue', hue: 225, re: /\b(blue|navy|azure|sapphire|cobalt|indigo)\b/gi },
    { name: 'purple', hue: 275, re: /\b(purple|violet|lavender|lilac|amethyst)\b/gi },
    { name: 'pink', hue: 315, re: /\b(pink|magenta|fuchsia)\b/gi },
    { name: 'red', hue: 0, re: /\b(red|crimson|scarlet|ruby)\b/gi },
  ];

  const parseColor = (v) => {
    const s = String(v || '').trim().toLowerCase();
    if (!s || s === 'auto') return null;
    if (NAMES[s]) return NAMES[s];
    const m = s.match(/^#?([0-9a-f]{6})$/);
    if (m) return `#${m[1].toUpperCase()}`;
    const short = s.match(/^#([0-9a-f]{3})$/);
    return short ? `#${short[1].replace(/./g, '$&$&').toUpperCase()}` : null;
  };
  const describe = (hex) => (LABELS[hex] ? `${LABELS[hex]} (${hex})` : hex);

  const clash = (key, hue) => {
    let d = Math.abs(hue - key.hue);
    if (d > 180) d = 360 - d;
    // Gold tints green faster than cyan does.
    const none = key.hue === 120 && hue > 120 ? 75 : key.none;
    const c = d <= key.full ? 1 : d >= none ? 0 : (none - d) / (none - key.full);
    // Shaded green goes towards teal, so blue is no better than green for green subjects: use magenta.
    return key.hue === 240 && hue >= 90 && hue < 165 ? 1 : c;
  };
  const hueName = (hue) => {
    if (hue < 25 || hue >= 340) return 'red or skin tones';
    if (hue < 70) return 'gold, orange or yellow';
    if (hue < 165) return 'green';
    if (hue < 200) return 'teal';
    if (hue < 255) return 'blue';
    return hue < 290 ? 'purple' : 'pink';
  };

  // The background line MythicFrame writes itself: never a user choice.
  const OWN_LINE = /flat solid (?:[A-Z]+ \(#[0-9A-F]{6}\)|#[0-9A-F]{6})(?: background)?/g;
  const NOT_SUBJECT = /^\s*(?:WORLD CONTEXT|GAME CONTEXT|NARRATIVE CONTEXT|STYLE|STYLE CONSTRAINT|RENDER STYLE|\[STYLE SNIPPET\]).*$/gim;
  const COLOR = '(white|black|gr[ea]y|green|blue|magenta|fuchsia|pink|red|cyan|yellow|#[0-9a-f]{6}\\b)';
  const BACKDROP = '(?:background|backdrop|bg|screen)';
  const BEFORE = new RegExp(`${COLOR}(?:\\s*\\(?#[0-9a-f]{6}\\)?)?(?:[\\s-]+(?:chroma|key|color|colour|solid|flat|studio))*[\\s-]*${BACKDROP}\\b`, 'gi');
  const AFTER = new RegExp(`\\b${BACKDROP}(?:\\s+(?:color|colour))?\\s*(?::|=|is|in|of)?\\s*(?:(?:a|an|the|pure|plain|flat|solid|uniform|bright)[\\s,]+)*${COLOR}`, 'gi');

  /** A background color the prompt itself asks for, or null. */
  const findExplicit = (text) => {
    const t = String(text || '').replace(OWN_LINE, ' ');
    for (const re of [BEFORE, AFTER]) {
      for (const m of t.matchAll(re)) {
        if (/\b(no|not|non|without|avoid|never|instead of|except|remove|replace)\b[^.,;]*$/i.test(t.slice(Math.max(0, m.index - 24), m.index))) continue;
        const exact = m[0].match(/#[0-9a-f]{6}/i);
        return parseColor(exact ? exact[0] : m[1]);
      }
    }
    return null;
  };

  /** Subject color words in the prompt: [{ name, hue }], each color once. */
  const colorWords = (text) => {
    const t = String(text || '').replace(OWN_LINE, ' ').replace(NOT_SUBJECT, ' ').replace(BEFORE, ' ').replace(AFTER, ' ')
      .replace(/\b(?:no|not|without|avoid|never)\s+[\w-]+/gi, ' ');
    return WORDS.filter(w => t.search(w.re) >= 0).map(({ name, hue }) => ({ name, hue }));
  };

  /** Subject colors in one picture: 36 hue bins, each the colorfulness-weighted share of the subject. Ignores its flat backdrop. */
  const measurePixels = (data, w, h) => {
    const at = (x, y) => (y * w + x) * 4;
    const dist = (i, c) => Math.hypot(data[i] - c[0], data[i + 1] - c[1], data[i + 2] - c[2]);
    const corners = [at(1, 1), at(w - 2, 1), at(1, h - 2), at(w - 2, h - 2)].filter(i => data[i + 3] > 128);
    const rgb = (i) => [data[i], data[i + 1], data[i + 2]];
    const bg = corners.map(rgb).find(c => corners.filter(i => dist(i, c) < 40).length >= 2);
    const out = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p++) if (data[p * 4 + 3] < 128) out[p] = 1;
    if (bg) {
      const keyed = Math.max(...bg) - Math.min(...bg) > 120; // a chroma backdrop: also skip it inside gaps
      const stack = [];
      const visit = (x, y) => {
        if (x < 0 || y < 0 || x >= w || y >= h) return;
        const p = y * w + x;
        if (out[p] || dist(p * 4, bg) >= 48) return;
        out[p] = 1;
        stack.push(p);
      };
      for (let x = 0; x < w; x++) { visit(x, 0); visit(x, h - 1); }
      for (let y = 0; y < h; y++) { visit(0, y); visit(w - 1, y); }
      while (stack.length) {
        const p = stack.pop(), x = p % w, y = (p - x) / w;
        visit(x - 1, y); visit(x + 1, y); visit(x, y - 1); visit(x, y + 1);
      }
      if (keyed) {
        for (let p = 0; p < w * h; p++) if (dist(p * 4, bg) < 90) out[p] = 1;
        // Edge pixels are tinted by a chroma backdrop: skip a 3px rim, or an old green screen would count as a green subject.
        for (let n = 0; n < 3; n++) {
          const prev = out.slice();
          for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
            const p = y * w + x;
            if (prev[p - 1] || prev[p + 1] || prev[p - w] || prev[p + w]) out[p] = 1;
          }
        }
      }
    }
    const bins = new Array(36).fill(0);
    let subject = 0;
    for (let p = 0; p < w * h; p++) {
      if (out[p]) continue;
      subject++;
      const [r, g, b] = rgb(p * 4);
      const max = Math.max(r, g, b), c = max - Math.min(r, g, b);
      if (c < 30) continue; // grey, black, white, bare metal
      const hue = (60 * (max === r ? (g - b) / c : max === g ? 2 + (b - r) / c : 4 + (r - g) / c) + 360) % 360;
      bins[Math.floor(hue / 10) % 36] += Math.min(1, c / 110);
    }
    return subject ? bins.map(v => v / subject) : null;
  };

  /** Measures reference images (data: or blob: URLs). Needs a browser or extension worker; returns null when nothing is readable. */
  const measureImages = async (urls) => {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null;
    const all = [];
    for (const url of urls || []) {
      if (!/^(data:image\/|blob:)/.test(url || '')) continue;
      try {
        const bmp = await createImageBitmap(await (await fetch(url)).blob());
        const k = Math.min(1, 160 / Math.max(bmp.width, bmp.height));
        const w = Math.max(3, Math.round(bmp.width * k)), h = Math.max(3, Math.round(bmp.height * k));
        const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0, w, h);
        bmp.close();
        const bins = measurePixels(ctx.getImageData(0, 0, w, h).data, w, h);
        if (bins) all.push(bins);
      } catch (e) {}
    }
    // Highest share over all pictures: a green outfit in one of three references still counts in full.
    return all.length ? all[0].map((_, i) => Math.max(...all.map(b => b[i]))) : null;
  };

  /** @returns {{hex: string, auto: boolean, reason: string, warning?: string}} */
  const pick = ({ text = '', keyColor = null, bins = null } = {}) => {
    const chosen = parseColor(keyColor);
    if (chosen) return { hex: chosen, auto: false, reason: 'chosen explicitly' };
    const named = findExplicit(text);
    if (named) return { hex: named, auto: false, reason: 'asked for in the prompt' };

    const words = colorWords(text);
    const from = bins ? 'the reference' : 'the prompt';
    const scored = CANDIDATES.map(key => {
      const hits = [
        ...(bins || []).map((v, i) => ({ name: hueName(i * 10 + 5), v: v * clash(key, i * 10 + 5) })),
        ...words.map(w => ({ name: w.name, v: TEXT_WEIGHT * (bins ? 0.5 : 1) * clash(key, w.hue) })),
      ];
      const score = hits.reduce((s, x) => s + x.v, 0);
      const by = {};
      for (const x of hits) by[x.name] = (by[x.name] || 0) + x.v;
      return { key, score, main: Object.keys(by).sort((a, b) => by[b] - by[a])[0] };
    });
    const best = scored.find(s => s.score < OK_SCORE) || scored.reduce((a, b) => (b.score < a.score ? b : a));
    const label = (s) => LABELS[s.key.hex].toLowerCase();
    const skipped = scored.slice(0, scored.indexOf(best)).filter(s => s.score >= OK_SCORE);
    const near = [...new Set(skipped.map(s => s.main))].join(' and ');
    let reason;
    if (best.score >= OK_SCORE) reason = `no key color is fully free: ${label(best)} is the least bad, near the ${best.main} in ${from}`;
    else if (skipped.length) reason = `the ${near} in ${from} would mix with a ${skipped.map(label).join(' or ')} background`;
    else if (bins || words.length) reason = `no large green or gold areas in ${from}`;
    else reason = 'default, no color information in the prompt';
    const result = { hex: best.key.hex, auto: true, reason };
    if (best.score >= WARN_SCORE) result.warning = `every key color is close to a subject color. Check the ${best.main} areas after removing the ${label(best)} background.`;
    return result;
  };

  /** Puts the final color into the background line MythicFrame wrote. */
  const applyToPrompt = (prompt, hex) => String(prompt).replace(OWN_LINE, (m) => `flat solid ${describe(hex)}${m.endsWith(' background') ? ' background' : ''}`);

  globalThis.MythicKeyColor = { parseColor, describe, findExplicit, colorWords, measurePixels, measureImages, pick, applyToPrompt };
})();
