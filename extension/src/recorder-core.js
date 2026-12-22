// Turns a raw recorded event plus a screenshot into a step in a guide.
// Shared by the Chrome service worker and the desktop recorder.
import { getGuide, putGuide, putImage, deleteImage, uid } from './db.js';
import { defaultTitle } from './titles.js';

const MAX_SHOT_WIDTH = 1920;

// Replace a region with coarse blocks so its text can't be read. Coordinates are canvas pixels.
export function pixelate(ctx, r) {
  const { canvas } = ctx;
  const x = Math.max(0, Math.floor(r.x)), y = Math.max(0, Math.floor(r.y));
  const w = Math.min(canvas.width, Math.ceil(r.x + r.w)) - x, h = Math.min(canvas.height, Math.ceil(r.y + r.h)) - y;
  if (w <= 0 || h <= 0) return;
  const cell = Math.max(10, Math.min(h / 2, 40));
  const sw = Math.max(1, Math.round(w / cell)), sh = Math.max(1, Math.round(h / cell));
  const tmp = new OffscreenCanvas(sw, sh);
  tmp.getContext('2d').drawImage(canvas, x, y, w, h, 0, 0, sw, sh);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tmp, 0, 0, sw, sh, x, y, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.fillStyle = 'rgba(40,40,48,.55)';
  ctx.fillRect(x, y, w, h);
}

// Crop, scale down very large captures, pixelate redacted regions, and convert rects to image pixels.
// raw.rect, raw.redact and raw.crop share one unit; raw.viewport.w is the full capture's width in it.
export async function processShot(bmp, raw) {
  const unit = bmp.width / (raw.viewport?.w || bmp.width); // captured px per unit
  const c = raw.crop || { x: 0, y: 0, w: bmp.width / unit, h: bmp.height / unit };
  const srcW = c.w * unit, srcH = c.h * unit;
  const out = Math.min(1, MAX_SHOT_WIDTH / srcW);
  const W = Math.round(srcW * out), H = Math.round(srcH * out);
  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bmp, c.x * unit, c.y * unit, srcW, srcH, 0, 0, W, H);
  const k = unit * out;
  const toImage = (r) => ({ x: (r.x - c.x) * k, y: (r.y - c.y) * k, w: r.w * k, h: r.h * k });

  for (const r of raw.redact || []) pixelate(ctx, toImage(r));

  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return { blob, width: W, height: H, highlight: raw.rect ? toImage(raw.rect) : null };
}

// "ref" identifies a control for the length of one desktop recording; web pages use the selector.
function sameTarget(a, b) {
  if (!a || !b) return false;
  if (a.ref || b.ref) return a.ref === b.ref;
  return !!a.selector && a.selector === b.selector;
}

// takeShot() resolves to an ImageBitmap/VideoFrame-like image, or null. Returns the guide if it changed.
export async function addStep(guideId, raw, takeShot) {
  const guide = await getGuide(guideId);
  if (!guide) return null;
  const last = guide.steps[guide.steps.length - 1];
  const same = sameTarget(last?.target, raw.target);

  // Enter right after typing in the same field: fold it into the typing step.
  if (raw.kind === 'key' && (raw.key || 'Enter') === 'Enter' && last?.kind === 'type' && same) {
    last.pressEnter = true;
    if (last.titleIsAuto) last.title = defaultTitle(last);
    await putGuide(guide);
    return guide;
  }
  // The second press of a double-click updates the click that is already there.
  const sameSpot = same || (raw.target?.role === 'window' && last?.target?.role === 'window' && Date.now() - last.timestamp < 1500);
  if (raw.kind === 'click' && raw.clicks === 2 && last?.kind === 'click' && sameSpot && last.button === raw.button) {
    last.clicks = 2;
    if (last.titleIsAuto) last.title = defaultTitle(last);
    await putGuide(guide);
    return guide;
  }
  // Duplicate type event (Enter flush followed by change on blur).
  if (raw.kind === 'type' && last?.kind === 'type' && same && raw.value != null &&
      last.value === raw.value && Date.now() - last.timestamp < 15000) return null;
  // Empty text entry carries no instruction.
  if (raw.kind === 'type' && !raw.sensitive && !raw.unreadable && !raw.value) return null;

  const shot = await takeShot();

  const step = {
    id: uid(),
    kind: raw.kind,
    title: '',
    titleIsAuto: true,
    description: '',
    note: null,
    url: raw.url || '',
    pageTitle: raw.pageTitle || '',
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
  for (const key of ['key', 'button', 'clicks', 'pressEnter', 'app', 'toTarget', 'checkPrivacy']) {
    if (raw[key]) step[key] = raw[key];
  }
  step.title = defaultTitle(step);

  if (shot) {
    try {
      const p = await processShot(shot, raw);
      step.screenshotId = uid();
      await putImage(step.screenshotId, p.blob);
      step.imageSize = { w: p.width, h: p.height };
      step.highlight = p.highlight;
    } catch (e) {
      step.screenshotId = null;
      console.warn('[StepCapture] screenshot processing failed', e);
    } finally {
      shot.close?.();
    }
  }

  // Click into a text field followed by typing in it: keep only the typing step.
  if ((raw.kind === 'type' || raw.kind === 'select') && last?.kind === 'click' && last.focusOnly && same) {
    guide.steps.pop();
    if (last.screenshotId) await deleteImage(last.screenshotId);
  }
  if (raw.kind === 'click' && raw.focusOnly) step.focusOnly = true;

  guide.steps.push(step);
  await putGuide(guide);
  return guide;
}
