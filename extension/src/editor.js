import { isDesktop, exportPdf, listMonitors, onGuideUpdated } from 'sc-platform';
import { getGuide, putGuide, listGuides, deleteGuide, getImage, putImage, deleteImage, newGuide, uid, getSettings, saveSettings } from './db.js';
import { defaultTitle, hostOf } from './titles.js';
import { pixelate } from './recorder-core.js';
import { exportMarkdownZip, exportHTML, exportJSON, download, slug } from './export.js';
import { generateGuideText, describeApiError } from './ai.js';

const $ = (s, el = document) => el.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
};

let guide = null;
const objectUrls = new Map(); // screenshotId -> object URL

// ---------- persistence ----------

let saveTimer = null;
function save(now = false) {
  clearTimeout(saveTimer);
  const run = () => guide && putGuide(guide);
  if (now) return run();
  saveTimer = setTimeout(run, 400);
}

async function imgUrl(id) {
  if (!objectUrls.has(id)) {
    const b = await getImage(id);
    if (!b) return null;
    objectUrls.set(id, URL.createObjectURL(b));
  }
  return objectUrls.get(id);
}

function autosize(t) {
  t.style.height = 'auto';
  t.style.height = t.scrollHeight + 'px';
}
const autosizeAll = () => document.querySelectorAll('textarea').forEach(autosize);
addEventListener('resize', autosizeAll);

// ---------- toast ----------

let toastTimer;
function toast(text, action) {
  const t = $('#toast');
  t.replaceChildren(h('span', {}, text));
  if (action) t.append(h('button', { onclick: () => { action.run(); t.hidden = true; } }, action.label));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; action?.expire?.(); }, action ? 8000 : 3500);
}

// ---------- routing ----------

async function route() {
  const id = location.hash.slice(1);
  if (id) {
    guide = await getGuide(id);
    if (!guide) { location.hash = ''; return; }
    $('#library').hidden = true;
    $('#editor').hidden = false;
    renderGuide();
  } else {
    guide = null;
    $('#editor').hidden = true;
    $('#library').hidden = false;
    renderLibrary();
  }
}
addEventListener('hashchange', route);

// ---------- library ----------

async function renderLibrary() {
  document.title = 'StepCapture · Guides';
  const grid = $('#guide-grid');
  const guides = await listGuides();
  grid.replaceChildren();
  if (!guides.length) {
    grid.append(h('div', { class: 'empty', style: 'grid-column:1/-1' }, isDesktop ? 'No guides yet. Press Record to capture your first one.' : 'No guides yet. Click the StepCapture button in your toolbar and press Start recording.'));
    return;
  }
  for (const g of guides) {
    const thumb = h('div', { class: 'thumb' });
    const first = g.steps.find((s) => s.screenshotId && s.showScreenshot);
    if (first) imgUrl(first.screenshotId).then((u) => u && (thumb.style.backgroundImage = `url(${u})`));
    grid.append(h('div', { class: 'gcard', onclick: () => (location.hash = g.id) },
      thumb,
      h('div', { class: 'info' },
        h('h3', {}, g.title, g.audience === 'agent' ? h('span', { class: 'tag' }, 'Agent') : null),
        h('small', {}, `${g.steps.length} steps · ${new Date(g.updatedAt).toLocaleString()}`))));
  }
}

$('#btn-new').onclick = async () => {
  const g = newGuide();
  g.steps.push(textStep());
  await putGuide(g);
  location.hash = g.id;
};

$('#import').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.format !== 'stepcapture.guide') throw new Error('Not a StepCapture guide file.');
    const g = { ...newGuide(), title: data.title, summary: data.summary || '', audience: data.audience || 'human', steps: [] };
    for (const s of data.steps || []) {
      const step = { ...s, id: uid() };
      delete step.screenshot;
      step.screenshotId = null;
      if (s.screenshot) {
        step.screenshotId = uid();
        await putImage(step.screenshotId, await (await fetch(s.screenshot)).blob());
      }
      g.steps.push(step);
    }
    await putGuide(g);
    location.hash = g.id;
  } catch (err) {
    toast(`Import failed: ${err.message}`);
  }
  e.target.value = '';
};

// ---------- guide editor ----------

function textStep() {
  return {
    id: uid(), kind: 'note', title: 'Describe this step', titleIsAuto: false, description: '', note: null,
    url: '', pageTitle: '', target: null, value: null, sensitive: false, screenshotId: null, imageSize: null,
    highlight: null, showScreenshot: true, expected: '', timestamp: Date.now(),
  };
}

function renderGuide() {
  document.title = `${guide.title} · StepCapture`;
  const t = $('#g-title'), s = $('#g-summary');
  t.value = guide.title;
  s.value = guide.summary || '';
  t.oninput = () => { guide.title = t.value; document.title = `${guide.title} · StepCapture`; autosize(t); save(); };
  s.oninput = () => { guide.summary = s.value; autosize(s); save(); };
  document.querySelectorAll('.seg button').forEach((b) => {
    b.setAttribute('aria-checked', String(guide.audience === b.dataset.aud));
    b.onclick = () => { guide.audience = b.dataset.aud; save(); renderGuide(); };
  });
  renderSteps();
  requestAnimationFrame(autosizeAll);
}

function renderSteps() {
  const ol = $('#steps');
  ol.replaceChildren(...guide.steps.map((st, i) => stepCard(st, i)));
  requestAnimationFrame(autosizeAll);
}

function move(i, j) {
  if (j < 0 || j >= guide.steps.length) return;
  const [st] = guide.steps.splice(i, 1);
  guide.steps.splice(j, 0, st);
  save();
  renderSteps();
}

function removeStep(i) {
  const [st] = guide.steps.splice(i, 1);
  save(true);
  renderSteps();
  let undone = false;
  toast('Step deleted.', {
    label: 'Undo',
    run: () => { undone = true; guide.steps.splice(i, 0, st); save(true); renderSteps(); },
    expire: () => { if (!undone && st.screenshotId) deleteImage(st.screenshotId); },
  });
}

let dragIndex = null;

function stepCard(st, i) {
  const agent = guide.audience === 'agent';
  const title = h('textarea', { class: 'step-title', rows: 1, 'aria-label': `Step ${i + 1} title` });
  title.value = st.title;
  title.oninput = () => { st.title = title.value; st.titleIsAuto = false; autosize(title); save(); };

  const desc = h('textarea', { class: 'step-desc', rows: 1, placeholder: 'Add details (optional)', 'aria-label': `Step ${i + 1} details` });
  desc.value = st.description || '';
  desc.oninput = () => { st.description = desc.value; autosize(desc); save(); };

  const metaBits = [];
  if (st.kind !== 'note') metaBits.push(st.kind);
  if (st.target?.label) metaBits.push(`“${st.target.label}”`);
  if (st.url) metaBits.push(hostOf(st.url));
  if (st.app) metaBits.push(st.app);
  if (st.sensitive) metaBits.push('🔒 redacted value');
  if (st.checkPrivacy && st.screenshotId) metaBits.push('⚠ check this image for private information');

  const tools = h('div', { class: 'step-tools' },
    h('button', { title: 'Move up', onclick: () => move(i, i - 1), disabled: i === 0 }, '↑'),
    h('button', { title: 'Move down', onclick: () => move(i, i + 1), disabled: i === guide.steps.length - 1 }, '↓'),
    st.note ? null : h('button', { onclick: () => { st.note = { kind: 'tip', text: '' }; save(); renderSteps(); } }, '+ Note'),
    st.screenshotId ? h('button', { onclick: () => { st.showScreenshot = !st.showScreenshot; save(); renderSteps(); } }, st.showScreenshot ? 'Hide image' : 'Show image') : null,
    st.screenshotId && st.showScreenshot ? h('button', { title: 'Permanently blur part of the image', 'aria-pressed': 'false', class: 'blur-toggle' }, 'Blur') : null,
    st.titleIsAuto === false && st.kind !== 'note' ? h('button', { title: 'Reset to the recorded action', onclick: () => { st.title = defaultTitle(st); st.titleIsAuto = true; save(); renderSteps(); } }, 'Reset') : null,
    h('button', { title: 'Insert a text step below', onclick: () => { guide.steps.splice(i + 1, 0, textStep()); save(); renderSteps(); } }, '+ Step'),
    h('button', { class: 'danger', title: 'Delete step', onclick: () => removeStep(i) }, 'Delete'));

  const li = h('li', { class: 'step', 'data-id': st.id },
    h('div', { class: 'step-head' },
      h('div', { class: 'handle', draggable: 'true', title: 'Drag to reorder' }, String(i + 1)),
      h('div', { class: 'step-main' }, title, desc, metaBits.length ? h('div', { class: 'step-meta' }, metaBits.join(' · ')) : null),
      tools));

  if (agent) {
    const exp = h('textarea', { rows: 1, placeholder: 'What should the agent see when this step succeeds?' });
    exp.value = st.expected || '';
    exp.oninput = () => { st.expected = exp.value; autosize(exp); save(); };
    li.append(h('div', { class: 'field-row' }, h('label', {}, 'Expected'), exp));
    if (st.target?.selector) li.append(h('div', { class: 'field-row' }, h('label', {}, 'Selector'), h('code', { style: 'margin-top:6px;word-break:break-all' }, st.target.selector)));
  }

  if (st.note) {
    const kind = h('select', { 'aria-label': 'Note type' },
      ...['tip', 'warning', 'info'].map((k) => h('option', { value: k, selected: st.note.kind === k }, k === 'info' ? 'Note' : k[0].toUpperCase() + k.slice(1))));
    const text = h('textarea', { rows: 1, placeholder: 'Write a tip, warning or note…' });
    text.value = st.note.text;
    const box = h('div', { class: `note-box ${st.note.kind}` }, kind, text,
      h('button', { class: 'ghost', title: 'Remove note', style: 'border:0;padding:4px 8px', onclick: () => { st.note = null; save(); renderSteps(); } }, '✕'));
    kind.onchange = () => { st.note.kind = kind.value; box.className = `note-box ${kind.value}`; save(); };
    text.oninput = () => { st.note.text = text.value; autosize(text); save(); };
    li.append(box);
  }

  if (st.screenshotId && st.showScreenshot) li.append(shotView(st, $('.blur-toggle', tools)));

  // Drag and drop reordering (from the number badge).
  const handle = $('.handle', li);
  handle.addEventListener('dragstart', (e) => { dragIndex = i; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setDragImage(li, 20, 20); });
  handle.addEventListener('dragend', () => { li.classList.remove('dragging'); dragIndex = null; document.querySelectorAll('.drop-before').forEach((x) => x.classList.remove('drop-before')); });
  li.addEventListener('dragover', (e) => { if (dragIndex === null) return; e.preventDefault(); li.classList.add('drop-before'); });
  li.addEventListener('dragleave', () => li.classList.remove('drop-before'));
  li.addEventListener('drop', (e) => {
    e.preventDefault();
    if (dragIndex === null || dragIndex === i) return;
    move(dragIndex, dragIndex < i ? i - 1 : i);
  });
  return li;
}

// Screenshot with an editable highlight: drag on the image to draw a new box, click to remove.
// With the Blur tool on, dragging pixelates that part of the stored image instead.
function shotView(st, blurBtn) {
  const img = h('img', { alt: '' });
  imgUrl(st.screenshotId).then((u) => u && (img.src = u));
  const HINT = 'Drag to move the highlight · click to remove it';
  const hint = h('span', { class: 'hint' }, HINT);
  const hl = h('div', { class: 'hl' });
  const blurBox = h('div', { class: 'blur-box', hidden: true });
  const wrap = h('div', { class: 'shot' }, img, hl, blurBox, hint);
  const size = st.imageSize;
  const place = (r) => {
    if (!r || !size || st.showHighlight === false) { hl.hidden = true; return; }
    hl.hidden = false;
    const pad = 6;
    Object.assign(hl.style, {
      left: `calc(${(r.x / size.w) * 100}% - ${pad}px)`, top: `calc(${(r.y / size.h) * 100}% - ${pad}px)`,
      width: `calc(${(r.w / size.w) * 100}% + ${pad * 2}px)`, height: `calc(${(r.h / size.h) * 100}% + ${pad * 2}px)`,
    });
  };
  place(st.highlight);
  if (!size) return wrap;

  let blurring = false;
  blurBtn.onclick = () => {
    blurring = !blurring;
    blurBtn.setAttribute('aria-pressed', String(blurring));
    hint.textContent = blurring ? 'Drag over anything private to blur it' : HINT;
  };
  const drawBox = (r) => {
    if (!blurring) return place(r);
    blurBox.hidden = false;
    Object.assign(blurBox.style, {
      left: `${(r.x / size.w) * 100}%`, top: `${(r.y / size.h) * 100}%`,
      width: `${(r.w / size.w) * 100}%`, height: `${(r.h / size.h) * 100}%`,
    });
  };

  let start = null;
  const toImg = (e) => {
    const b = wrap.getBoundingClientRect();
    return { x: ((e.clientX - b.left) / b.width) * size.w, y: ((e.clientY - b.top) / b.height) * size.h };
  };
  wrap.addEventListener('pointerdown', (e) => { start = toImg(e); wrap.setPointerCapture(e.pointerId); });
  wrap.addEventListener('pointermove', (e) => {
    if (!start) return;
    const p = toImg(e);
    drawBox({ x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) });
  });
  wrap.addEventListener('pointerup', (e) => {
    if (!start) return;
    const p = toImg(e);
    const r = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
    start = null;
    if (blurring) {
      blurBox.hidden = true;
      if (r.w >= 4 && r.h >= 4) blurImage(st, r).catch((err) => toast(`Blur failed: ${err.message}`));
      return;
    }
    if (r.w < 8 && r.h < 8) { st.showHighlight = false; place(null); toast('Highlight removed. Drag on the image to add one.'); }
    else { st.highlight = r; st.showHighlight = true; place(r); }
    save();
  });
  return wrap;
}

// The stored image is overwritten right away; the original lives in memory only while Undo is offered.
async function blurImage(st, rect) {
  const before = await getImage(st.screenshotId);
  const bmp = await createImageBitmap(before);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0);
  pixelate(ctx, rect);
  const store = async (blob) => {
    await putImage(st.screenshotId, blob);
    URL.revokeObjectURL(objectUrls.get(st.screenshotId));
    objectUrls.delete(st.screenshotId);
    const img = $(`.step[data-id="${st.id}"] .shot img`);
    if (img) img.src = await imgUrl(st.screenshotId);
  };
  await store(await c.convertToBlob({ type: 'image/png' }));
  toast('Area blurred.', { label: 'Undo', run: () => store(before) });
}

$('#btn-add-step').onclick = () => { guide.steps.push(textStep()); save(); renderSteps(); };

$('#btn-delete-guide').onclick = async () => {
  if (!confirm(`Delete “${guide.title}” and all its screenshots? This cannot be undone.`)) return;
  await deleteGuide(guide.id);
  location.hash = '';
};

// ---------- AI ----------

$('#btn-ai').onclick = async () => {
  const btn = $('#btn-ai'), status = $('#ai-status');
  const settings = await getSettings();
  if (!settings.apiKey) { openSettings(); return; }
  if (!guide.steps.length) return;
  btn.disabled = true;
  status.hidden = false;
  status.className = 'ai-status';
  const setStatus = (m) => (status.textContent = m);
  try {
    await save(true);
    const snapshot = JSON.parse(JSON.stringify(guide));
    const out = await generateGuideText(snapshot, settings, setStatus);
    guide.title = out.title || guide.title;
    guide.summary = out.summary || guide.summary;
    const byId = new Map(out.steps.map((s) => [s.id, s]));
    let n = 0;
    for (const st of guide.steps) {
      const r = byId.get(st.id);
      if (!r) continue;
      st.title = r.title || st.title;
      st.description = r.description || '';
      if (r.expected) st.expected = r.expected;
      st.titleIsAuto = false;
      n++;
    }
    await save(true);
    renderGuide();
    status.textContent = `Claude rewrote ${n} steps, the title and the summary. Edit anything you like; changes save automatically.`;
    setTimeout(() => (status.hidden = true), 9000);
  } catch (e) {
    status.className = 'ai-status error';
    status.textContent = describeApiError(e);
  } finally {
    btn.disabled = false;
  }
};

// ---------- export ----------

$('#btn-export').onclick = (e) => { e.stopPropagation(); $('#export-menu').hidden = !$('#export-menu').hidden; };
document.addEventListener('click', () => ($('#export-menu').hidden = true));
$('#export-menu').onclick = async (e) => {
  const kind = e.target.dataset.exp;
  if (!kind) return;
  await save(true);
  const name = slug(guide.title);
  try {
    if (kind === 'pdf') return void await exportPdf(guide, `${name}.pdf`);
    toast('Preparing export…');
    if (kind === 'md') download(await exportMarkdownZip(guide), `${name}.zip`);
    if (kind === 'html') download(await exportHTML(guide), `${name}.html`);
    if (kind === 'json') download(await exportJSON(guide), `${name}.stepcapture.json`);
  } catch (err) {
    toast(`Export failed: ${err.message}`);
  }
};

// ---------- settings ----------

async function openSettings() {
  const s = await getSettings();
  $('#s-key').value = s.apiKey;
  $('#s-model').value = s.model;
  $('#s-redact').value = s.redaction;
  $('#s-images').checked = s.aiImages;
  $('#s-area').value = s.captureArea;
  const monitors = await listMonitors();
  $('#s-monitor').replaceChildren(h('option', { value: 'all' }, 'All monitors'), ...monitors.map((m) => h('option', { value: m.id }, m.name)));
  $('#s-monitor').value = monitors.some((m) => m.id === s.monitor) ? s.monitor : 'all';
  $('#settings').showModal();
}
$('#btn-settings').onclick = openSettings;
$('#settings').addEventListener('close', async () => {
  if ($('#settings').returnValue !== 'save') return;
  await saveSettings({
    apiKey: $('#s-key').value.trim(),
    model: $('#s-model').value,
    redaction: $('#s-redact').value,
    aiImages: $('#s-images').checked,
    captureArea: $('#s-area').value,
    monitor: $('#s-monitor').value,
  });
  toast('Settings saved.');
});

// Live updates while a recording is adding steps to the open guide.
onGuideUpdated(async (m) => {
  if (guide && m.guideId === guide.id) {
    const fresh = await getGuide(guide.id);
    if (fresh) { guide = fresh; renderSteps(); }
  } else if (!guide) renderLibrary();
});

document.body.classList.add(isDesktop ? 'on-desktop' : 'in-chrome');
route();
