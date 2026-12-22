// One recording: turns global mouse and keyboard events into raw steps for recorder-core.
//
// Key presses are only used to notice that typing happened. The text itself comes from the
// field, through the accessibility API, so passwords and typed text in unreadable places
// (terminals, documents) are never collected.
import { UiohookKey as K } from 'uiohook-napi';
import { SENSITIVE_RE } from '../../extension/src/sensitive.js';

const ROLES = {
  Button: 'button', SplitButton: 'button', CheckBox: 'checkbox', RadioButton: 'radio button', ComboBox: 'dropdown',
  Edit: 'field', Hyperlink: 'link', ListItem: 'item', MenuItem: 'menu item', TabItem: 'tab', TreeItem: 'item',
  DataItem: 'cell', HeaderItem: 'column header', Slider: 'slider', Spinner: 'spinner', Document: 'document',
  Window: 'window',
};
const AREA_ROLES = new Set(['', 'document', 'window']);
const REPEATABLE = new Set(['button', 'checkbox', 'spinner', 'link']); // two quick clicks here are two clicks

const TEXT_KEYS = new Set([
  ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('').map((c) => K[c]),
  ...Array.from({ length: 10 }, (_, i) => K[`Numpad${i}`]),
  K.NumpadMultiply, K.NumpadAdd, K.NumpadSubtract, K.NumpadDecimal, K.NumpadDivide,
  K.Semicolon, K.Equal, K.Comma, K.Minus, K.Period, K.Slash, K.Backquote, K.BracketLeft, K.Backslash,
  K.BracketRight, K.Quote, K.Space, K.Backspace, K.Delete,
]);
const KEY_NAMES = new Map(Object.entries(K).filter(([n]) => !/^Numpad/.test(n)).map(([n, code]) => [code, n]));
KEY_NAMES.set(K.NumpadEnter, 'Enter');
const MODIFIERS = new Set([K.Ctrl, K.CtrlRight, K.Alt, K.AltRight, K.Shift, K.ShiftRight, K.Meta, K.MetaRight]);
const ALONE = /^(Enter|Escape|F\d+)$/;

const clean = (s, max = 80) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
};
const DOUBLE_CLICK_MS = 500;
const inside = (r, x, y) => r && x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
const area = (r) => (r ? r.w * r.h : 0);
const union = (a, b) => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
const intersect = (a, b) => {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y, w: Math.min(a.x + a.w, b.x + b.w) - x, h: Math.min(a.y + a.h, b.y + b.h) - y };
};
const MIN_WINDOW = { w: 360, h: 240 };

export class Session {
  // helper: native UI helper. grab(): freezes the current picture of every monitor, returns its id.
  // emit(raw, grabId): one step, in order; raw === null releases the pictures unused.
  // displays(): [{ id, bounds }] in input-event coordinates. isOwn(x, y): the point is on our own UI.
  constructor({ helper, grab, emit, displays, isOwn, isShortcut, settings, now = Date.now }) {
    Object.assign(this, { helper, grab, emit, displays, isOwn, isShortcut, settings, now });
    this.queue = Promise.resolve();
    this.down = null;
    this.press = null; // the last mouse press, for counting multiple clicks
    this.typing = null;
    this.held = new Set();
    this.lastPoint = null;
    this.fieldCache = new Map(); // window -> last redaction rects, for windows that close on click
  }

  displayAt({ x, y }) {
    const all = this.displays();
    return all.find((d) => inside(d.bounds, x, y)) || all[0];
  }

  // The monitor a window is on, judged by its centre; otherwise the one last clicked.
  displayOf(win) {
    const r = !win?.shell && win?.rect;
    return this.displayAt(r ? { x: r.x + r.w / 2, y: r.y + r.h / 2 } : this.lastPoint || { x: 0, y: 0 });
  }

  // Recording can be limited to one monitor. If that monitor is unplugged, record them all.
  isRecorded(display) {
    const only = this.settings.monitor;
    return !only || only === 'all' || String(display.id) === only || !this.displays().some((d) => String(d.id) === only);
  }

  // Freeze the screen now; `work` (async) builds the step, or null to drop it. Steps keep their order.
  record(work, frame = this.grab()) {
    const started = work().catch((e) => { console.warn('[session]', e); return null; });
    this.queue = this.queue.then(async () => this.emit(await started, frame));
  }

  // ---------- mouse ----------

  // The input hook has its own click counter, but on Windows it also counts clicks seconds apart.
  countClicks(e) {
    const p = this.press, now = this.now();
    const again = p && p.button === e.button && now - p.time <= DOUBLE_CLICK_MS && Math.hypot(e.x - p.x, e.y - p.y) < 6;
    this.press = { x: e.x, y: e.y, button: e.button, time: now, clicks: again ? p.clicks + 1 : 1 };
    return this.press.clicks;
  }

  mousedown(e) {
    const clicks = this.countClicks(e);
    this.lastPoint = { x: e.x, y: e.y };
    if (this.isOwn(e.x, e.y)) { this.down = null; return; }
    this.flushTyping();
    const display = this.displayAt(e);
    if (!this.isRecorded(display)) { this.down = null; return; }
    const at = this.helper.request('at', { x: e.x, y: e.y });
    const redact = at.then((r) => this.redaction(r?.win, r?.fg));
    this.down = { x: e.x, y: e.y, button: e.button, clicks, display, at, redact, frame: this.grab() };
  }

  mouseup(e) {
    const d = this.down;
    this.down = null;
    if (!d || d.button !== e.button) return;
    const dragged = Math.hypot(e.x - d.x, e.y - d.y) > 12;
    const end = dragged ? this.helper.request('at', { x: e.x, y: e.y }) : null;
    const build = async () => {
      const r = await d.at;
      const target = this.target(r?.el, r?.win || r?.fg);
      const raw = {
        kind: dragged ? 'drag' : 'click', target,
        button: d.button === 2 ? 'right' : d.button === 3 ? 'middle' : undefined,
        focusOnly: !dragged && d.button === 1 && target.role === 'field',
        sensitive: false,
      };
      if (d.clicks >= 2 && !dragged && !REPEATABLE.has(target.role)) {
        if (d.clicks > 2) return null;
        raw.clicks = 2;
      }
      if (dragged) {
        const to = await end;
        const toTarget = to?.el && this.target(to.el, to.win);
        if (toTarget && toTarget.ref !== target.ref && toTarget.label) raw.toTarget = toTarget;
      }
      return this.finish(raw, { display: d.display, el: r?.el, role: target.role, win: r?.win, fg: r?.fg, point: d, redact: await d.redact });
    };
    this.record(build, d.frame);
  }

  // ---------- keyboard ----------

  keyup(e) { this.held.delete(e.keycode); }

  keydown(e) {
    const repeat = this.held.has(e.keycode);
    this.held.add(e.keycode);
    if (MODIFIERS.has(e.keycode) || this.isShortcut(e)) return;

    const altGr = e.ctrlKey && e.altKey;
    const command = (e.ctrlKey || e.altKey || e.metaKey) && !altGr;
    const paste = e.keycode === K.V && e.ctrlKey && !e.altKey && !e.shiftKey;
    if ((TEXT_KEYS.has(e.keycode) && !command) || paste) return this.typed(paste);
    if (repeat) return;

    const name = KEY_NAMES.get(e.keycode);
    if (!name) return;
    if (name === 'Enter' && !command && this.typing) return this.flushTyping({ enter: true });
    if (name === 'Tab') return this.flushTyping(); // moving on, or Alt+Tab
    if (!command && !ALONE.test(name)) return;
    this.flushTyping();
    this.pressed(this.combo(e, name));
  }

  combo(e, name) {
    const parts = [];
    if (e.metaKey) parts.push('Windows');
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    return [...parts, name.replace(/^Arrow/, '')].join('+');
  }

  pressed(key) {
    const focused = this.helper.request('focused');
    this.record(async () => {
      const r = await focused;
      const redact = await this.redaction(r?.fg, r?.fg);
      return this.finish({ kind: 'key', key, target: this.target(null, r?.fg) }, { display: this.displayOf(r?.fg), win: r?.fg, fg: r?.fg, redact });
    });
  }

  typed(paste) {
    this.typing ??= { snapshot: this.helper.request('focused'), pasteOnly: true };
    const t = this.typing;
    if (!paste) t.pasteOnly = false;
    // Keep a recent copy of the value in case the field is gone by the time the step is written.
    clearTimeout(t.timer);
    t.timer = setTimeout(async () => { const r = await this.helper.request('value'); if (r?.value) t.latest = r; }, 150);
  }

  flushTyping({ enter = false } = {}) {
    const t = this.typing;
    if (!t) return;
    this.typing = null;
    clearTimeout(t.timer);
    const latest = this.helper.request('value');
    this.record(async () => {
      const [r, now] = [await t.snapshot, await latest];
      const target = this.target(r?.el, r?.fg);
      const sensitive = this.isSensitive(r?.el, target.role);
      // Only trust a value read from this very field: focus may already be in the next one, which can hold a secret.
      const own = [now, t.latest].filter((v) => v && v.ref === r?.el?.ref).map((v) => v.value);
      const value = sensitive ? null : own.find(Boolean) || r?.value || null;
      const redact = await this.redaction(r?.fg, r?.fg);
      if (sensitive && r?.el?.rect) redact.rects.push(r.el.rect);
      const raw = {
        kind: 'type', target, sensitive, value: value && clean(value, 500), pressEnter: enter,
        unreadable: !sensitive && (r?.value ?? own[0] ?? null) === null,
      };
      if (raw.unreadable && t.pasteOnly) Object.assign(raw, { kind: 'key', key: 'Ctrl+V' });
      return this.finish(raw, { display: this.displayOf(r?.fg), el: r?.el, role: target.role, win: r?.fg, fg: r?.fg, redact });
    });
  }

  // ---------- describing ----------

  target(el, win) {
    const role = ROLES[el?.type] ?? '';
    const label = clean(el?.name);
    // Nothing useful under the pointer: name the window instead.
    if (!el || (!label && !role)) return { tag: 'window', type: '', role: 'window', label: clean(win?.title || win?.app), selector: '', ref: el?.ref || '' };
    const q = (s) => JSON.stringify(s);
    const selector = [el.type, label && `[Name=${q(label)}]`, el.autoId && `[AutomationId=${q(clean(el.autoId))}]`].filter(Boolean).join('');
    return { tag: el.type, type: el.type, role, label, selector, ref: el.ref || '' };
  }

  isSensitive(el, role) {
    if (!el) return false;
    if (el.password) return true;
    if (role !== undefined && role !== 'field') return false;
    return this.settings.redaction === 'all-inputs' || SENSITIVE_RE.test(`${el.name || ''} ${el.autoId || ''}`);
  }

  // Which fields to blur. `checked` is false when the window's fields could not be read.
  async redaction(win, fg) {
    const w = win?.shell ? fg : win;
    if (!w?.hwnd) return { rects: [], checked: false };
    const r = await this.helper.request('fields', { hwnd: w.hwnd });
    const key = `${w.hwnd}:${JSON.stringify(w.rect)}`;
    if (!r?.fields) {
      const cached = this.fieldCache.get(key);
      return { rects: [...(cached || [])], checked: !!cached };
    }
    const rects = r.fields.filter((f) => f.rect && this.isSensitive(f)).map((f) => f.rect);
    this.fieldCache.set(key, rects);
    return { rects: [...rects], checked: true };
  }

  // Convert to coordinates relative to the captured display and pick the part of the screen to keep.
  finish(raw, { display, el, role, win, fg, point, redact }) {
    if (!this.isRecorded(display)) return null;
    const b = display.bounds;
    const local = (r) => ({ x: r.x - b.x, y: r.y - b.y, w: r.w, h: r.h });

    let rect = el?.rect || null;
    const big = rect && area(rect) > 0.35 * area(win?.rect || b);
    if (point && (!rect || (AREA_ROLES.has(role) && area(rect) > 40000) || big)) rect = { x: point.x - 24, y: point.y - 24, w: 48, h: 48 };

    const main = win && !win.shell ? win : null;
    let crop = null, title = main || fg;
    if (this.settings.captureArea !== 'screen' && main?.rect) {
      crop = main.rect;
      // Menus and other small pop-ups: show them with the window they belong to.
      if (crop.w < MIN_WINDOW.w || crop.h < MIN_WINDOW.h) {
        const owner = fg && fg.pid === main.pid && fg.rect && !fg.shell ? fg : null;
        crop = owner ? union(crop, owner.rect) : null;
        if (owner?.title) title = owner;
      }
      if (crop) crop = intersect(rect ? union(crop, rect) : crop, b);
      if (crop && (crop.w < 80 || crop.h < 80)) crop = null;
    }

    const app = clean(win?.shell ? '' : (main || fg)?.app);
    return {
      ...raw,
      displayId: display.id,
      pageTitle: clean(title?.title, 120), app,
      rect: rect && local(rect),
      redact: redact.rects.map(local),
      crop: crop && local(crop),
      viewport: { w: b.w, h: b.h },
      checkPrivacy: !redact.checked,
      // "Blur every field" can't be honoured if the fields are unknown, so leave the image out.
      noShot: !redact.checked && this.settings.redaction === 'all-inputs',
    };
  }

  // Resolves when every step has been emitted.
  async finishAll() {
    this.flushTyping();
    await this.queue;
  }
}
