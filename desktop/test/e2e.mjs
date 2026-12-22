// End-to-end check of the desktop app: record real input, then edit and export.
//   Windows: a small WinForms program is driven with real mouse and keyboard input, and the
//            real UI helper names the controls. This is the check that matters.
//   Linux:   a browser page driven with xdotool, with control names supplied by the page. For development.
// Needs Playwright. Set APP to a packaged executable to test that instead of the source build.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { _electron, chromium } = require('playwright');
const HERE = import.meta.dirname, ROOT = path.resolve(HERE, '../..');
const OUT = path.join(ROOT, 'test/out');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WIN = process.platform === 'win32';

// Click near the end of text fields, so the caret lands after the text.
const across = (id, w) => (id.startsWith('txt') ? w - 12 : Math.min(w / 2, 60));

async function windowsForm() {
  const exe = path.join(OUT, 'OrderForm.exe');
  execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), ['/nologo', '/target:exe', `/out:${exe}`, '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', path.join(HERE, 'fixtures/OrderForm.cs')], { stdio: 'inherit' });
  const child = spawn(exe, { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => (await lines.next()).value;
  const rects = {};
  for (let l; (l = await next()) !== 'ready';) { const [id, ...n] = l.split(' '); rects[id] = n.map(Number); }
  const send = async (line) => { child.stdin.write(line + '\n'); await next(); };
  return {
    env: {}, rects,
    click: (id, how = '', dy) => { const [x, y, w, h] = rects[id]; return send(`click ${x + across(id, w) | 0} ${y + (dy ?? h / 2) | 0} ${how}`.trim()); },
    keys: (text) => send(`keys ${text}`),
    close: () => child.stdin.end(),
  };
}

async function linuxPage() {
  const browser = await chromium.launch({ headless: false, args: ['--window-position=120,90', '--window-size=700,520'] });
  const page = await browser.newPage({ viewport: null });
  await page.setContent(`<title>Acme Orders</title><style>body{font:16px sans-serif}label{display:block;margin:14px}input{width:300px}</style>
    <label>Customer name <input id=txtCustomer></label><label>API key <input id=txtToken></label><label>Login <input id=txtLogin type=password></label>
    <select id=lstItems size=3 aria-label=Items><option>Laptop<option>Monitor<option>Keyboard</select><p><button id=btnSave>Save order</button>`);
  const ask = (q) => page.evaluate((q) => {
    const ox = screenX, oy = screenY + outerHeight - innerHeight;
    const type = { INPUT: 'Edit', BUTTON: 'Button', OPTION: 'ListItem', SELECT: 'List' };
    const rect = (n) => { const r = n.getBoundingClientRect(); return { x: r.x + ox, y: r.y + oy, w: r.width, h: r.height }; };
    const el = (n) => type[n?.tagName] ? { type: type[n.tagName], name: n.labels?.[0]?.innerText.trim() || n.innerText, autoId: n.id, password: n.type === 'password', ref: n.id || n.innerText, rect: rect(n) } : null;
    const win = { hwnd: 1, pid: 1, title: document.title, app: 'Acme', rect: { x: screenX, y: screenY, w: outerWidth, h: outerHeight } };
    const a = document.activeElement, value = a.type === 'text' ? a.value : null;
    if (q.cmd === 'at') return { win, fg: win, el: el(document.elementFromPoint(q.x - ox, q.y - oy)) };
    if (q.cmd === 'focused') { window.last = a; return { fg: win, el: el(a), value }; }
    if (q.cmd === 'value') return { ref: window.last?.id, value: window.last?.type === 'text' ? window.last.value : null };
    if (q.cmd === 'fields') return { fields: [...document.querySelectorAll('input')].map(el) };
    if (q.cmd === 'rects') return Object.fromEntries([...document.querySelectorAll('[id]')].map((n) => [n.id, Object.values(rect(n))]));
  }, q);
  const server = createServer(async (req, res) => { let b = ''; for await (const c of req) b += c; const q = JSON.parse(b); res.end(JSON.stringify({ id: q.id, ...(await ask(q)) })); }).listen(0);
  const helper = path.join(mkdtempSync(path.join(tmpdir(), 'sc-')), 'helper');
  writeFileSync(helper, `#!/usr/bin/env node
require('readline').createInterface({ input: process.stdin }).on('line', async (l) => console.log(await (await fetch('http://localhost:${server.address().port}', { method: 'POST', body: l })).text()));`, { mode: 0o755 });
  const rects = await ask({ cmd: 'rects' });
  const x = (...a) => execFileSync('xdotool', a.map(String));
  return {
    env: { STEPCAPTURE_HELPER: helper }, rects,
    click: async (id, how, dy) => { const [l, t, w, h] = rects[id]; x('mousemove', l + across(id, w) | 0, t + (dy ?? h / 2) | 0); await sleep(60); x('click', ...(how === 'double' ? ['--repeat', 2, '--delay', 60] : []), how === 'right' ? 3 : 1); },
    keys: async (text) => { for (const p of text.split(/(\{ENTER\}|\^s)/).filter(Boolean)) p === '{ENTER}' ? x('key', 'Return') : p === '^s' ? x('key', 'ctrl+s') : x('type', '--delay', 25, p); },
    close: async () => { await browser.close(); server.close(); },
  };
}

const form = await (WIN ? windowsForm() : linuxPage());
const app = await _electron.launch({
  ...(process.env.APP ? { executablePath: process.env.APP, args: [] } : { executablePath: require('electron'), args: ['--no-sandbox', ROOT] }),
  env: { ...process.env, ...form.env, STEPCAPTURE_DATA: mkdtempSync(path.join(tmpdir(), 'sc-data-')) },
});
app.process().stderr.on('data', (d) => /session|helper|Error/.test(d) && process.stderr.write(d));
const page = async (name) => { for (let i = 0; i < 100; i++) { const p = app.windows().find((w) => w.url().includes(name)); if (p) return p; await sleep(100); } throw new Error(`${name} did not open`); };
const editor = await page('editor.html');
const errors = [];
editor.on('pageerror', (e) => errors.push(e.message));
(await page('recorder.html')).on('console', (m) => m.type() === 'error' && errors.push(m.text()));

// Changing a setting survives a round trip.
await editor.click('#btn-settings');
console.log('monitors:', await editor.locator('#s-monitor option').allTextContents());
assert.equal(await editor.inputValue('#s-area'), 'screen');
await editor.fill('#s-key', 'sk-ant-test');
if (WIN) { await editor.click('#s-save'); await editor.waitForSelector('#toast:not([hidden])'); assert.ok(!readFileSync(path.join(await app.evaluate(({ app }) => app.getPath('userData')), 'settings.json'), 'utf8').includes('sk-ant-test')); }
else await editor.click('#settings button[value=cancel]');

await editor.click('#btn-record');
const pill = await page('pill.html');
await pill.waitForFunction(() => /Recording/.test(document.getElementById('status').textContent));
await sleep(1200);
await pill.screenshot({ path: path.join(OUT, 'pill.png') });

await form.click('txtCustomer'); await form.keys('Jordan Lee'); await sleep(300);
await form.click('txtToken'); await form.keys('tok-hunter2'); await sleep(300);
await form.click('txtLogin'); await form.keys('pw-hunter2'); await sleep(300);
await form.click('lstItems', '', 8); await sleep(900);
await form.click('lstItems', 'double', 8); await sleep(900);
await form.click('btnSave'); await sleep(500);
await form.keys('^s'); await sleep(500);
await pill.click('#pause'); await form.click('btnSave'); await sleep(300); await pill.click('#pause');
await form.click('txtCustomer'); await form.keys(' Jr{ENTER}'); await sleep(500);

await pill.click('#stop');
await editor.waitForSelector('.step');
await sleep(500);
const guide = await editor.evaluate(async () => {
  const db = await new Promise((r) => { const q = indexedDB.open('stepcapture'); q.onsuccess = () => r(q.result); });
  return new Promise((r) => { const q = db.transaction('guides').objectStore('guides').getAll(); q.onsuccess = () => r(q.result[0]); });
});
writeFileSync(path.join(OUT, 'desktop-guide.json'), JSON.stringify(guide, null, 2));
console.log(guide.title);
for (const s of guide.steps) console.log(` - ${s.title} | ${s.app} / ${s.pageTitle} | shot=${JSON.stringify(s.imageSize)} hl=${JSON.stringify(s.highlight)} check=${!!s.checkPrivacy}`);
await editor.screenshot({ path: path.join(OUT, 'desktop-editor.png'), fullPage: true });
if (process.env.CI) console.log('THUMB ' + (await editor.screenshot({ type: 'jpeg', quality: 35, fullPage: true, scale: 'css', clip: { x: 100, y: 0, width: 960, height: 2100 } })).toString('base64')); // TEMP

// Export: HTML through the page, PDF through the main process with the save dialog answered.
await app.evaluate(({ dialog, session }, out) => {
  dialog.showSaveDialog = async () => ({ filePath: `${out}/desktop.pdf` });
  session.defaultSession.on('will-download', (_e, item) => item.setSavePath(`${out}/desktop.html`));
}, OUT.replaceAll('\\', '/'));
await editor.click('#btn-export'); await editor.click('[data-exp=html]');
await editor.click('#btn-export'); await editor.click('[data-exp=pdf]');
await sleep(5000);

const titles = guide.steps.map((s) => s.title);
assert.deepEqual(titles, [
  'Type "Jordan Lee" in the "Customer name" field',
  'Enter your api key in the "API key" field',
  'Enter your login in the "Login" field',
  'Click the "Laptop" item',
  'Double-click the "Laptop" item',
  'Click the "Save order" button',
  'Press Ctrl+S',
  'Type "Jordan Lee Jr" in the "Customer name" field and press Enter',
]);
assert.ok(guide.steps.every((s) => s.screenshotId && s.imageSize.w > 600 && !s.checkPrivacy));
assert.ok(!JSON.stringify(guide).includes('hunter2'));
// The highlight sits on the button that was clicked, in screenshot pixels.
const screenWidth = await app.evaluate(({ screen }) => { const d = screen.getPrimaryDisplay(); return d.size.width * d.scaleFactor; });
const save = guide.steps.find((s) => /Save order/.test(s.title)), k = save.imageSize.w / screenWidth;
const [left, top, width, height] = form.rects.btnSave.map((n) => n * k), hl = save.highlight;
assert.ok(Math.abs(hl.x - left) < 4 && Math.abs(hl.y - top) < 4 && Math.abs(hl.w - width) < 8 && Math.abs(hl.h - height) < 8, `highlight ${JSON.stringify(hl)} is not on ${[left, top, width, height]}`);
assert.ok(readFileSync(path.join(OUT, 'desktop.html'), 'utf8').includes('data:image/png'));
assert.equal(readFileSync(path.join(OUT, 'desktop.pdf')).subarray(0, 5).toString(), '%PDF-');
assert.deepEqual(errors, []);
await form.close();
await app.close();
console.log('Desktop end-to-end check passed.');
process.exit(0);
