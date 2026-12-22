// Rendering + export: annotated screenshots, Markdown (zip), self-contained HTML, JSON.
import JSZip from 'jszip';
import { getImage } from './db.js';

const ACCENT = '#2f6fed';
const NOTE_LABEL = { tip: 'Tip', warning: 'Warning', info: 'Note' };

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Minimal inline formatting: **bold**, `code`, line breaks.
export const inline = (s) => esc(s)
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/`([^`]+?)`/g, '<code>$1</code>')
  .replace(/\n/g, '<br>');

export function visibleSteps(guide) {
  return guide.steps.filter((s) => !s.hidden);
}

// Screenshot with the highlight burned in. Returns a Blob (PNG) or null.
export async function renderAnnotated(step, maxWidth = 1600) {
  if (!step.screenshotId || !step.showScreenshot) return null;
  const blob = await getImage(step.screenshotId);
  if (!blob) return null;
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, maxWidth / bmp.width);
  const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
  const ctx = c.getContext('2d');
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const h = step.highlight;
  if (h && step.showHighlight !== false) {
    const pad = 6 * k + 4;
    const x = h.x * k - pad, y = h.y * k - pad, w = h.w * k + pad * 2, hh = h.h * k + pad * 2;
    // Soft dim outside the target.
    ctx.save();
    ctx.fillStyle = 'rgba(10,12,20,.28)';
    ctx.beginPath();
    ctx.rect(0, 0, c.width, c.height);
    roundRect(ctx, x, y, w, hh, 8);
    ctx.fill('evenodd');
    ctx.restore();
    ctx.lineWidth = Math.max(3, 4 * k);
    ctx.strokeStyle = ACCENT;
    ctx.beginPath();
    roundRect(ctx, x, y, w, hh, 8);
    ctx.stroke();
  }
  return c.convertToBlob({ type: 'image/png' });
}

function roundRect(ctx, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function blobToDataUrl(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.readAsDataURL(blob);
  });
}

export function slug(s) {
  return (s || 'guide').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'guide';
}

function agentFacts(step) {
  const out = [];
  if (step.url) out.push(['URL', step.url]);
  if (step.app) out.push(['Program', step.app], ['Window', step.pageTitle]);
  if (step.key) out.push(['Keys', step.key]);
  if (step.target?.selector) out.push(['Selector', step.target.selector]);
  if (step.kind === 'type' || step.kind === 'select') {
    out.push(['Value', step.sensitive ? '(secret: use stored credential)' : step.value ?? '(your text)']);
  }
  if (step.expected) out.push(['Expected', step.expected]);
  return out;
}

// ---------- Markdown ----------

export function guideToMarkdown(guide, imagePath) {
  const agent = guide.audience === 'agent';
  const steps = visibleSteps(guide);
  const lines = [`# ${guide.title}`, ''];
  if (guide.summary) lines.push(guide.summary, '');
  if (agent) {
    const start = steps.find((s) => s.url)?.url;
    if (start) lines.push(`**Start URL:** ${start}`, '');
  }
  steps.forEach((s, i) => {
    lines.push(`## ${i + 1}. ${s.title}`, '');
    if (s.description) lines.push(s.description, '');
    if (agent) {
      for (const [k, v] of agentFacts(s)) lines.push(`- **${k}:** ${k === 'Selector' ? '`' + v + '`' : v}`);
      if (agentFacts(s).length) lines.push('');
    }
    if (s.note?.text) lines.push(`> **${NOTE_LABEL[s.note.kind] || 'Note'}:** ${s.note.text.replace(/\n/g, '\n> ')}`, '');
    const p = imagePath(s, i);
    if (p) lines.push(`![Step ${i + 1}](${p})`, '');
  });
  return lines.join('\n');
}

export async function exportMarkdownZip(guide) {
  const zip = new JSZip();
  const names = new Map();
  const steps = visibleSteps(guide);
  for (const [i, s] of steps.entries()) {
    const png = await renderAnnotated(s);
    if (png) {
      const name = `images/step-${String(i + 1).padStart(2, '0')}.png`;
      zip.file(name, png);
      names.set(s.id, name);
    }
  }
  zip.file('README.md', guideToMarkdown(guide, (s) => names.get(s.id)));
  return zip.generateAsync({ type: 'blob' });
}

// ---------- HTML ----------

export const DOC_CSS = `
:root{--fg:#17181c;--muted:#5f636d;--line:#e4e5e9;--bg:#fff;--soft:#f6f7f9;--accent:${ACCENT};--tip:#1f8a5b;--warn:#b25e00;--info:${ACCENT}}
@media (prefers-color-scheme:dark){:root:not(.print){--fg:#eceef2;--muted:#9a9fa9;--line:#2c2e35;--bg:#141519;--soft:#1d1f24}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:860px;margin:0 auto;padding:48px 20px 80px}
h1{font-size:30px;line-height:1.2;margin:0 0 12px}
.summary{color:var(--muted);font-size:17px;margin:0 0 12px}
.meta{color:var(--muted);font-size:13px;border-bottom:1px solid var(--line);padding-bottom:20px;margin-bottom:32px}
.step{margin:0 0 40px;break-inside:avoid-page}
.step h2{display:flex;gap:12px;align-items:flex-start;font-size:19px;line-height:1.35;margin:0 0 8px}
.num{flex:none;width:28px;height:28px;border-radius:50%;background:var(--accent);color:#fff;font-size:14px;display:grid;place-items:center;margin-top:-1px}
.step p{margin:0 0 10px 40px}
.facts{margin:0 0 10px 40px;padding:10px 14px;background:var(--soft);border-radius:8px;font-size:14px;list-style:none}
.facts li{margin:2px 0;word-break:break-all}
.facts b{display:inline-block;min-width:80px;color:var(--muted);font-weight:600}
.note{margin:0 0 12px 40px;padding:10px 14px;border-left:4px solid var(--info);background:var(--soft);border-radius:0 8px 8px 0;font-size:15px}
.note.tip{border-color:var(--tip)}.note.warning{border-color:var(--warn)}
.note b{display:block;font-size:12px;text-transform:uppercase;letter-spacing:.05em}
.step img{display:block;max-width:calc(100% - 40px);margin-left:40px;border:1px solid var(--line);border-radius:10px}
code{font:13px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--soft);padding:1px 5px;border-radius:4px}
footer{color:var(--muted);font-size:12px;text-align:center;margin-top:48px}
@media (max-width:600px){.step p,.facts,.note{margin-left:0}.step img{margin-left:0;max-width:100%}}
@media print{main{padding:0}.step{break-inside:avoid}h1{font-size:26px}}
`;

export function guideBodyHTML(guide, imgSrc) {
  const agent = guide.audience === 'agent';
  const steps = visibleSteps(guide);
  const start = steps.find((s) => s.url)?.url;
  let html = `<h1>${esc(guide.title)}</h1>`;
  if (guide.summary) html += `<p class="summary">${inline(guide.summary)}</p>`;
  html += `<div class="meta">${steps.length} steps${agent && start ? ` · Start URL: <code>${esc(start)}</code>` : ''} · Updated ${new Date(guide.updatedAt).toLocaleDateString()}</div>`;
  steps.forEach((s, i) => {
    html += `<section class="step"><h2><span class="num">${i + 1}</span><span>${inline(s.title)}</span></h2>`;
    if (s.description) html += `<p>${inline(s.description)}</p>`;
    if (agent) {
      const f = agentFacts(s);
      if (f.length) html += `<ul class="facts">${f.map(([k, v]) => `<li><b>${k}</b> ${k === 'Selector' || k === 'URL' ? `<code>${esc(v)}</code>` : esc(v)}</li>`).join('')}</ul>`;
    }
    if (s.note?.text) html += `<div class="note ${esc(s.note.kind)}"><b>${NOTE_LABEL[s.note.kind] || 'Note'}</b>${inline(s.note.text)}</div>`;
    const src = imgSrc(s);
    if (src) html += `<img src="${src}" alt="Screenshot for step ${i + 1}">`;
    html += `</section>`;
  });
  return html;
}

export async function exportHTML(guide) {
  const srcs = new Map();
  for (const s of visibleSteps(guide)) {
    const png = await renderAnnotated(s, 1400);
    if (png) srcs.set(s.id, await blobToDataUrl(png));
  }
  const body = guideBodyHTML(guide, (s) => srcs.get(s.id));
  const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(guide.title)}</title><style>${DOC_CSS}</style></head><body><main>${body}<footer>Made with StepCapture</footer></main></body></html>`;
  return new Blob([doc], { type: 'text/html' });
}

// ---------- JSON (backup / agent consumption) ----------

export async function exportJSON(guide, { withImages = true } = {}) {
  const out = { format: 'stepcapture.guide', version: 1, ...guide, steps: [] };
  for (const s of guide.steps) {
    const copy = { ...s };
    if (withImages && s.screenshotId) {
      const b = await getImage(s.screenshotId);
      if (b) copy.screenshot = await blobToDataUrl(b);
    }
    out.steps.push(copy);
  }
  return new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
}

export function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
