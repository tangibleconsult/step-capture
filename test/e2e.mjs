// End-to-end check: load the built extension in Chromium, record a workflow on local
// fixture pages, then open the editor, run a mocked AI pass, and export.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve('.');
const OUT = process.env.OUT || path.join(ROOT, 'test/out');
mkdirSync(OUT, { recursive: true });

const server = http.createServer((req, res) => {
  const f = path.join(ROOT, 'test/fixtures', req.url.split('?')[0].replace(/^\//, '') || 'login.html');
  let body;
  try { body = readFileSync(f); } catch { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(body);
}).listen(0);
const base = `http://localhost:${server.address().port}/`;

const ext = path.join(ROOT, 'dist');
const ctx = await chromium.launchPersistentContext('', {
  headless: true, channel: 'chromium',
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  viewport: { width: 1280, height: 800 },
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const extId = sw.url().split('/')[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];

const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push('page: ' + e.message));
await page.goto(base + 'login.html');

// Start recording via the same message the popup sends.
const ctl = await ctx.newPage();
ctl.on('pageerror', (e) => errors.push('ctl: ' + e.message));
await ctl.goto(`chrome-extension://${extId}/popup.html`);
await page.bringToFront();
await ctl.evaluate(async () => {
  const [tab] = (await chrome.tabs.query({})).filter((t) => t.url.includes('login.html'));
  await chrome.runtime.sendMessage({ type: 'sc:start', tab: { url: tab.url, title: tab.title, windowId: tab.windowId, id: tab.id } });
});
await sleep(1200);

await page.click('#email'); await page.keyboard.type('jordan@acme.test'); await sleep(700);
await page.click('#pw'); await page.keyboard.type('hunter2-secret'); await sleep(700);
await page.click('#region'); await sleep(600); await page.keyboard.press('Escape'); await page.selectOption('#region', 'Europe'); await sleep(700);
await page.click('button[type=submit]');
await page.waitForURL(/dashboard/); await sleep(1200);
await page.click('#po'); await page.keyboard.type('Laptops for new hires'); await page.keyboard.press('Enter'); await sleep(700);
await page.click('#new-po'); await sleep(1200);

const rec = await ctl.evaluate(() => chrome.runtime.sendMessage({ type: 'sc:get-state' }));
await ctl.evaluate(() => chrome.runtime.sendMessage({ type: 'sc:stop' }));
await sleep(1500);

const editor = ctx.pages().find((p) => p.url().includes('editor.html')) || await ctx.newPage();
editor.on('pageerror', (e) => errors.push('editor: ' + e.message));
if (!editor.url().includes('editor.html')) await editor.goto(`chrome-extension://${extId}/editor.html#${rec.guideId}`);
await editor.waitForSelector('.step');
await editor.setViewportSize({ width: 1100, height: 900 });
await sleep(500);

const guide = await editor.evaluate(async (id) => {
  const db = await new Promise((r) => { const q = indexedDB.open('stepcapture'); q.onsuccess = () => r(q.result); });
  return new Promise((r) => { const q = db.transaction('guides').objectStore('guides').get(id); q.onsuccess = () => r(q.result); });
}, rec.guideId);
console.log('STEPS:');
for (const s of guide.steps) console.log(` - [${s.kind}] ${s.title}  | value=${JSON.stringify(s.value)} sensitive=${s.sensitive} shot=${!!s.screenshotId} hl=${!!s.highlight}`);
writeFileSync(path.join(OUT, 'guide.json'), JSON.stringify(guide, null, 2));
await editor.screenshot({ path: path.join(OUT, 'editor.png'), fullPage: true });

// Mocked AI pass: check the request shape and that the response is applied.
let apiBody = null;
await ctx.route('https://api.anthropic.com/**', async (route) => {
  apiBody = JSON.parse(route.request().postData());
  const out = { title: 'Create a purchase order in Acme', summary: 'How to sign in and create a PO.', steps: guide.steps.map((s, i) => ({ id: s.id, title: `AI step ${i + 1}`, description: '', expected: i === guide.steps.length - 1 ? 'A confirmation shows the new PO number.' : '' })) };
  const msg = { id: 'msg_1', type: 'message', role: 'assistant', model: apiBody.model, content: [{ type: 'text', text: JSON.stringify(out) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  const ev = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  const body = ev('message_start', { message: { ...msg, content: [], stop_reason: null } })
    + ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    + ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: JSON.stringify(out) } })
    + ev('content_block_stop', { index: 0 })
    + ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 10 } })
    + ev('message_stop', {});
  await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body });
});
await editor.evaluate(() => chrome.storage.local.set({ settings: { apiKey: 'sk-ant-test', model: 'claude-opus-5-5', redaction: 'sensitive', aiImages: true } }));
await editor.click('[data-aud="agent"]');
await editor.click('#btn-ai');
await editor.waitForFunction(() => /rewrote|error|API/i.test(document.querySelector('#ai-status')?.textContent || ''), null, { timeout: 30000 });
console.log('AI STATUS:', await editor.textContent('#ai-status'));
if (apiBody) {
  const imgs = apiBody.messages[0].content.filter((c) => c.type === 'image').length;
  console.log('AI REQUEST:', { model: apiBody.model, fallbacks: apiBody.fallbacks, format: apiBody.output_config?.format?.type, images: imgs, redactedLeak: JSON.stringify(apiBody).includes('hunter2') });
}
await sleep(400);
await editor.screenshot({ path: path.join(OUT, 'editor-ai.png'), fullPage: true });

// HTML export via the module directly.
const dl = editor.waitForEvent('download');
await editor.click('#btn-export'); await editor.click('[data-exp="html"]');
const file = await dl; await file.saveAs(path.join(OUT, 'export.html'));
const dl2 = editor.waitForEvent('download');
await editor.click('#btn-export'); await editor.click('[data-exp="md"]');
await (await dl2).saveAs(path.join(OUT, 'export.zip'));

const exported = await ctx.newPage();
await exported.goto('file://' + path.join(OUT, 'export.html'));
await exported.setViewportSize({ width: 900, height: 900 });
await exported.screenshot({ path: path.join(OUT, 'export-html.png'), fullPage: true });
console.log('HTML contains password?', readFileSync(path.join(OUT, 'export.html'), 'utf8').includes('hunter2'));

console.log('ERRORS:', errors);
await ctx.close();
server.close();
