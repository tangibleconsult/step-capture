// Content script: turns user interactions into step events and sends them to the
// service worker, which takes the screenshot. Runs on every page; the service
// worker drops events when no recording is active.

const SENSITIVE_RE = /pass(word|code)?|pwd|secret|token|api[-_]?key|ssn|social.?security|card|cc-?(num|csc|exp)|cvv|cvc|pin\b|iban|account.?num|routing|otp|2fa|mfa/i;

let recording = false;
let redaction = 'sensitive';

chrome.runtime.sendMessage({ type: 'sc:hello' }).then((r) => {
  if (r) { recording = r.recording; redaction = r.redaction; }
}).catch(() => {});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === 'sc:state') {
    recording = msg.recording;
    redaction = msg.redaction || redaction;
    toggleIndicator(recording);
  }
});

// ---------- element description ----------

function clean(s, max = 80) {
  if (!s) return '';
  s = String(s).replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function labelFor(el) {
  if (!el || el.nodeType !== 1) return '';
  const aria = el.getAttribute('aria-label');
  if (aria) return clean(aria);
  const labelledby = el.getAttribute('aria-labelledby');
  if (labelledby) {
    const t = labelledby.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ');
    if (clean(t)) return clean(t);
  }
  if (el.id) {
    const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (l && clean(l.innerText)) return clean(l.innerText);
  }
  const wrap = el.closest('label');
  if (wrap && clean(wrap.innerText)) return clean(wrap.innerText);
  if (el.placeholder) return clean(el.placeholder);
  const tag = el.tagName.toLowerCase();
  if (tag === 'input' && ['submit', 'button', 'reset'].includes(el.type) && el.value) return clean(el.value);
  if (tag === 'img' && el.alt) return clean(el.alt);
  const text = clean(el.innerText || el.textContent);
  if (text) return text;
  if (el.title) return clean(el.title);
  if (el.name) return clean(el.name);
  const img = el.querySelector?.('img[alt], svg[aria-label], [title]');
  if (img) return clean(img.getAttribute('alt') || img.getAttribute('aria-label') || img.getAttribute('title'));
  return '';
}

function roleOf(el) {
  const role = el.getAttribute('role');
  if (role) return role;
  const tag = el.tagName.toLowerCase();
  if (tag === 'a') return 'link';
  if (tag === 'button' || (tag === 'input' && ['submit', 'button', 'reset'].includes(el.type))) return 'button';
  if (tag === 'select') return 'dropdown';
  if (tag === 'textarea') return 'text field';
  if (tag === 'input') {
    if (el.type === 'checkbox') return 'checkbox';
    if (el.type === 'radio') return 'radio button';
    return 'field';
  }
  return '';
}

function selectorFor(el) {
  if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) return '#' + CSS.escape(el.id);
  for (const attr of ['data-testid', 'data-test', 'data-qa', 'name', 'aria-label']) {
    const v = el.getAttribute(attr);
    if (v) {
      const sel = `${el.tagName.toLowerCase()}[${attr}="${CSS.escape(v)}"]`;
      try { if (document.querySelectorAll(sel).length === 1) return sel; } catch {}
    }
  }
  const parts = [];
  let cur = el;
  while (cur && cur.nodeType === 1 && cur !== document.documentElement && parts.length < 5) {
    let part = cur.tagName.toLowerCase();
    if (cur.id) { parts.unshift('#' + CSS.escape(cur.id)); break; }
    const parent = cur.parentElement;
    if (parent) {
      const same = [...parent.children].filter((c) => c.tagName === cur.tagName);
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
    }
    parts.unshift(part);
    cur = parent;
  }
  return parts.join(' > ');
}

function isSensitive(el) {
  if (!el || el.nodeType !== 1) return false;
  if (el.closest('[data-sc-redact], .sc-redact')) return true;
  const tag = el.tagName.toLowerCase();
  if (!['input', 'textarea', 'select'].includes(tag) && !el.isContentEditable) return false;
  if (redaction === 'all-inputs' && tag !== 'select') return true;
  if (el.type === 'password') return true;
  const ac = el.getAttribute('autocomplete') || '';
  if (/cc-|password|one-time-code/.test(ac)) return true;
  const hay = [el.name, el.id, el.getAttribute('aria-label'), el.placeholder, labelFor(el)].join(' ');
  return SENSITIVE_RE.test(hay);
}

// Elements that carry the click: prefer the nearest interactive ancestor.
function interactiveTarget(el) {
  return el.closest('a, button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [role="checkbox"], [onclick], [contenteditable="true"]') || el;
}

function rectOf(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

function redactRects() {
  const rects = [];
  const fields = document.querySelectorAll('input, textarea, [contenteditable="true"], [data-sc-redact], .sc-redact');
  for (const f of fields) {
    if (f.matches('input[type="hidden"], input[type="checkbox"], input[type="radio"], input[type="submit"], input[type="button"]')) continue;
    if (!isSensitive(f)) continue;
    const r = rectOf(f);
    if (r.w < 2 || r.h < 2) continue;
    if (r.y + r.h < 0 || r.y > innerHeight || r.x + r.w < 0 || r.x > innerWidth) continue;
    rects.push(r);
  }
  return rects;
}

function describe(el) {
  return {
    tag: el.tagName.toLowerCase(),
    type: el.type || '',
    role: roleOf(el),
    label: labelFor(el),
    selector: selectorFor(el),
  };
}

function send(step, el) {
  if (!recording) return;
  if (el && el.closest('#__stepcapture_indicator')) return;
  // Keep the indicator out of the screenshot.
  const ind = document.getElementById('__stepcapture_indicator');
  if (ind) {
    ind.style.visibility = 'hidden';
    clearTimeout(send.t);
    send.t = setTimeout(() => { ind.style.visibility = 'visible'; }, 900);
  }
  chrome.runtime.sendMessage({
    type: 'sc:step',
    step: {
      ...step,
      url: location.href,
      pageTitle: document.title,
      rect: el ? rectOf(el) : null,
      redact: redactRects(),
      viewport: { w: innerWidth, h: innerHeight },
    },
  }).catch(() => {});
}

// ---------- listeners ----------

// change fires on blur, i.e. after the pointerdown on the next element. To keep steps in
// order, typed text is flushed before any click, and each value is only sent once.
const sentValue = new WeakMap();
const isTextField = (el) => {
  if (!el || !el.tagName) return false;
  const tag = el.tagName.toLowerCase();
  return tag === 'textarea' || (tag === 'input' && !['checkbox', 'radio', 'submit', 'button', 'reset', 'file', 'range', 'color', 'hidden'].includes(el.type));
};
function sendTyped(el, extra = {}) {
  if (!isTextField(el)) return;
  if (sentValue.get(el) === el.value) return;
  sentValue.set(el, el.value);
  const sensitive = isSensitive(el);
  send({ kind: 'type', target: describe(el), value: sensitive ? null : clean(el.value, 500), sensitive, ...extra }, el);
}
addEventListener('focusin', (e) => {
  if (isTextField(e.target) && !sentValue.has(e.target)) sentValue.set(e.target, e.target.value);
}, true);

// pointerdown fires before navigation/DOM changes, so the screenshot shows what the user clicked.
addEventListener('pointerdown', (e) => {
  if (!recording || e.button !== 0 || !e.isTrusted) return;
  const el = interactiveTarget(e.target);
  const active = document.activeElement;
  if (active && active !== el && isTextField(active)) sendTyped(active);
  const d = describe(el);
  // Text inputs get recorded on "change" with the typed value instead.
  const textLike = (d.tag === 'input' && !['checkbox', 'radio', 'submit', 'button', 'reset', 'file', 'range', 'color'].includes(d.type)) || d.tag === 'textarea' || d.tag === 'select';
  send({ kind: 'click', target: d, focusOnly: textLike, sensitive: isSensitive(el) }, el);
}, true);

addEventListener('change', (e) => {
  if (!recording) return;
  const el = e.target;
  if (!el || !el.tagName) return;
  const tag = el.tagName.toLowerCase();
  if (tag === 'select') {
    const opt = el.selectedOptions?.[0];
    send({ kind: 'select', target: describe(el), value: clean(opt ? opt.text : el.value), sensitive: false }, el);
    return;
  }
  if (tag === 'input' && ['checkbox', 'radio', 'submit', 'button', 'file', 'range', 'color'].includes(el.type)) return;
  if (e.isTrusted) sendTyped(el);
}, true);

addEventListener('keydown', (e) => {
  if (!recording || !e.isTrusted) return;
  if (e.key === 'Enter' && !e.shiftKey && e.target?.tagName?.toLowerCase() === 'input') {
    const el = e.target;
    // Flush the typed value first (change fires on blur, which may not happen before submit).
    sendTyped(el);
    send({ kind: 'key', key: 'Enter', target: describe(el), sensitive: false }, el);
  }
}, true);

// ---------- recording indicator ----------

function toggleIndicator(on) {
  const id = '__stepcapture_indicator';
  let n = document.getElementById(id);
  if (!on) { n?.remove(); return; }
  if (n || !document.body) return;
  n = document.createElement('div');
  n.id = id;
  n.setAttribute('data-sc-ignore', '');
  n.style.cssText = 'position:fixed;bottom:12px;right:12px;z-index:2147483647;background:#111;color:#fff;font:600 12px/1 system-ui,sans-serif;padding:7px 10px;border-radius:999px;display:flex;gap:6px;align-items:center;opacity:.85;pointer-events:none;box-shadow:0 2px 8px rgba(0,0,0,.3)';
  n.innerHTML = '<span style="width:8px;height:8px;border-radius:50%;background:#e5484d;display:inline-block"></span>Recording';
  document.body.appendChild(n);
}

document.addEventListener('DOMContentLoaded', () => toggleIndicator(recording));
