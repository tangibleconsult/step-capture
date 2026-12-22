// Service worker: owns recording state, takes screenshots, applies redaction,
// and writes steps into the active guide.
import { getGuide, putGuide, putImage, deleteImage, newGuide, uid, getSettings } from './db.js';
import { defaultTitle } from './titles.js';

const MAX_SHOT_WIDTH = 1920;

async function getState() {
  const { rec } = await chrome.storage.session.get('rec');
  return rec || { recording: false, paused: false, guideId: null };
}
const setState = (rec) => chrome.storage.session.set({ rec });

async function broadcast(rec) {
  const { redaction } = await getSettings();
  const active = rec.recording && !rec.paused;
  const tabs = await chrome.tabs.query({});
  for (const t of tabs) {
    chrome.tabs.sendMessage(t.id, { type: 'sc:state', recording: active, redaction }).catch(() => {});
  }
  await chrome.action.setBadgeText({ text: rec.recording ? (rec.paused ? '❚❚' : 'REC') : '' });
  await chrome.action.setBadgeBackgroundColor({ color: rec.paused ? '#8a8f98' : '#e5484d' });
}

// ---------- serialized step queue (keeps steps in order while screenshots are async) ----------

let queue = Promise.resolve();
const enqueue = (fn) => (queue = queue.then(fn).catch((e) => console.error('[StepCapture]', e)));

let lastCaptureAt = 0;
async function capture(windowId) {
  // Chrome allows ~2 captureVisibleTab calls per second.
  const wait = 520 - (Date.now() - lastCaptureAt);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCaptureAt = Date.now();
  try {
    return await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
  } catch (e) {
    console.warn('[StepCapture] capture failed', e);
    return null;
  }
}

// Pixelate redacted regions, scale down very large captures, and convert rects to image pixels.
async function processShot(dataUrl, step) {
  const blob = await (await fetch(dataUrl)).blob();
  const bmp = await createImageBitmap(blob);
  const vw = step.viewport?.w || bmp.width;
  const scaleIn = bmp.width / vw; // CSS px -> captured px
  const out = Math.min(1, MAX_SHOT_WIDTH / bmp.width);
  const W = Math.round(bmp.width * out), H = Math.round(bmp.height * out);
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, 0, 0, W, H);
  const k = scaleIn * out;

  for (const r of step.redact || []) {
    const x = Math.max(0, Math.floor(r.x * k)), y = Math.max(0, Math.floor(r.y * k));
    const w = Math.min(W - x, Math.ceil(r.w * k)), h = Math.min(H - y, Math.ceil(r.h * k));
    if (w <= 0 || h <= 0) continue;
    // Pixelate: shrink the region hard, then draw it back without smoothing.
    const cell = 10;
    const sw = Math.max(1, Math.round(w / cell)), sh = Math.max(1, Math.round(h / cell));
    const tmp = new OffscreenCanvas(sw, sh);
    tmp.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, sw, sh);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tmp, 0, 0, sw, sh, x, y, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.fillStyle = 'rgba(40,40,48,.55)';
    ctx.fillRect(x, y, w, h);
  }

  const png = await canvas.convertToBlob({ type: 'image/png' });
  const hl = step.rect
    ? { x: step.rect.x * k, y: step.rect.y * k, w: step.rect.w * k, h: step.rect.h * k }
    : null;
  return { blob: png, width: W, height: H, highlight: hl };
}

async function addStep(raw, sender) {
  const rec = await getState();
  if (!rec.recording || rec.paused || !rec.guideId) return;
  const guide = await getGuide(rec.guideId);
  if (!guide) return;
  const last = guide.steps[guide.steps.length - 1];

  // Enter right after typing in the same field: fold it into the typing step.
  if (raw.kind === 'key' && last?.kind === 'type' && last.target?.selector === raw.target?.selector) {
    last.pressEnter = true;
    if (last.titleIsAuto) last.title = defaultTitle(last);
    await putGuide(guide);
    return;
  }
  // Duplicate type event (Enter flush followed by change on blur).
  if (raw.kind === 'type' && last?.kind === 'type' && last.target?.selector === raw.target?.selector &&
      last.value === raw.value && Date.now() - last.timestamp < 15000) return;
  // Empty text entry carries no instruction.
  if (raw.kind === 'type' && !raw.sensitive && !raw.value) return;

  const shot = await capture(sender.tab.windowId);

  const step = {
    id: uid(),
    kind: raw.kind,
    title: '',
    titleIsAuto: true,
    description: '',
    note: null,
    url: raw.url,
    pageTitle: raw.pageTitle,
    target: raw.target || null,
    value: raw.value ?? null,
    sensitive: !!raw.sensitive,
    screenshotId: null,
    imageSize: null,
    highlight: null,
    showScreenshot: true,
    expected: '',
    timestamp: Date.now(),
  };
  step.title = defaultTitle(step);

  if (shot) {
    try {
      const p = await processShot(shot, raw);
      step.screenshotId = uid();
      await putImage(step.screenshotId, p.blob);
      step.imageSize = { w: p.width, h: p.height };
      step.highlight = p.highlight;
    } catch (e) {
      console.warn('[StepCapture] screenshot processing failed', e);
    }
  }

  // Click into a text field followed by typing in it: keep only the typing step.
  if ((raw.kind === 'type' || raw.kind === 'select') && last?.kind === 'click' && last.focusOnly && last.target?.selector === raw.target?.selector) {
    guide.steps.pop();
    if (last.screenshotId) await deleteImage(last.screenshotId);
  }
  if (raw.kind === 'click' && raw.focusOnly) step.focusOnly = true;

  guide.steps.push(step);
  await putGuide(guide);
  chrome.runtime.sendMessage({ type: 'sc:guide-updated', guideId: guide.id, count: guide.steps.length }).catch(() => {});
}

async function addNavigateStep(tabId, url) {
  const rec = await getState();
  if (!rec.recording || rec.paused) return;
  const tab = await chrome.tabs.get(tabId);
  await addStep({ kind: 'navigate', url, pageTitle: tab.title, viewport: null, redact: [] }, { tab });
}

// ---------- recording control ----------

async function start(tab) {
  const guide = newGuide();
  guide.title = tab?.title ? `How to … (${tab.title})`.slice(0, 120) : 'Untitled guide';
  await putGuide(guide);
  const rec = { recording: true, paused: false, guideId: guide.id };
  await setState(rec);
  // First step: where the workflow starts (captured before the indicator appears).
  if (tab?.url && /^https?:/.test(tab.url)) {
    await enqueue(() => addStep({ kind: 'navigate', url: tab.url, pageTitle: tab.title, viewport: null, redact: [] }, { tab }));
  }
  await broadcast(rec);
  return rec;
}

async function stop() {
  const rec = await getState();
  await queue;
  const done = { recording: false, paused: false, guideId: null };
  await setState(done);
  await broadcast(done);
  if (rec.guideId) chrome.tabs.create({ url: chrome.runtime.getURL(`editor.html#${rec.guideId}`) });
  return done;
}

async function pause(paused) {
  const rec = await getState();
  if (!rec.recording) return rec;
  rec.paused = paused;
  await setState(rec);
  await broadcast(rec);
  return rec;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg.type) {
      case 'sc:hello': {
        const rec = await getState();
        const { redaction } = await getSettings();
        return { recording: rec.recording && !rec.paused, redaction };
      }
      case 'sc:step':
        if (sender.tab) enqueue(() => addStep(msg.step, sender));
        return true;
      case 'sc:get-state': return getState();
      case 'sc:start': return start(msg.tab);
      case 'sc:stop': return stop();
      case 'sc:pause': return pause(!!msg.paused);
      default: return undefined;
    }
  })().then(sendResponse);
  return true;
});

// Address-bar navigations are not visible to the content script.
const pendingTyped = new Map();
chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId !== 0) return;
  if (['typed', 'auto_bookmark', 'generated', 'keyword'].includes(d.transitionType)) pendingTyped.set(d.tabId, d.url);
});
chrome.webNavigation.onCompleted.addListener((d) => {
  if (d.frameId !== 0 || !pendingTyped.has(d.tabId)) return;
  const url = pendingTyped.get(d.tabId);
  pendingTyped.delete(d.tabId);
  enqueue(() => addNavigateStep(d.tabId, url));
});

// New tabs / reloaded pages need the current state.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status !== 'complete') return;
  const rec = await getState();
  const { redaction } = await getSettings();
  chrome.tabs.sendMessage(tabId, { type: 'sc:state', recording: rec.recording && !rec.paused, redaction }).catch(() => {});
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== 'toggle-recording') return;
  const rec = await getState();
  if (rec.recording) await stop();
  else {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await start(tab);
  }
});

chrome.runtime.onStartup.addListener(async () => broadcast(await getState()));
