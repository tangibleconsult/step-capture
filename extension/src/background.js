// Service worker: owns recording state, takes screenshots, applies redaction,
// and writes steps into the active guide.
import { putGuide, newGuide, getSettings } from './db.js';
import { addStep as addStepToGuide } from './recorder-core.js';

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

async function addStep(raw, sender) {
  const rec = await getState();
  if (!rec.recording || rec.paused || !rec.guideId) return;
  const guide = await addStepToGuide(rec.guideId, raw, async () => {
    const shot = await capture(sender.tab.windowId);
    return shot && createImageBitmap(await (await fetch(shot)).blob());
  });
  if (guide) chrome.runtime.sendMessage({ type: 'sc:guide-updated', guideId: guide.id, count: guide.steps.length }).catch(() => {});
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
