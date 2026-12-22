import test from 'node:test';
import assert from 'node:assert/strict';
import { UiohookKey as K } from 'uiohook-napi';
import { Session } from '../src/session.js';
import { defaultTitle } from '../../extension/src/titles.js';

// Two monitors: 1920x1080 on the right of a 3840x2160 one.
const DISPLAYS = [{ id: 'big', bounds: { x: 0, y: 0, w: 3840, h: 2160 } }, { id: 'small', bounds: { x: 3840, y: 200, w: 1920, h: 1080 } }];
const win = (o) => ({ hwnd: 1, pid: 9, title: 'Orders', app: 'Acme', rect: { x: 100, y: 100, w: 1600, h: 1200 }, ...o });
const el = (o) => ({ type: 'Button', name: 'Save', autoId: 'btnSave', password: false, ref: '1', rect: { x: 200, y: 300, w: 90, h: 30 }, ...o });

function setup(answers, settings = {}) {
  const steps = [];
  let grabs = 0, time = 0;
  const helper = { request: async (cmd, args) => (typeof answers[cmd] === 'function' ? answers[cmd](args) : answers[cmd] ?? null) };
  const s = new Session({
    now: () => time, helper, displays: () => DISPLAYS, grab: () => ++grabs, isOwn: () => false, isShortcut: () => false,
    emit: (raw) => { if (raw) steps.push(raw); }, settings: { redaction: 'sensitive', captureArea: 'screen', monitor: 'all', ...settings },
  });
  const click = (x, y, { after = 2000, ...o } = {}) => { time += after; const e = { x, y, button: 1, ...o }; s.mousedown(e); s.mouseup(e); };
  const key = (code, o = {}) => { s.keydown({ keycode: code, ...o }); s.keyup({ keycode: code }); };
  return { s, steps, click, key, done: async () => { await s.finishAll(); return steps; } };
}
const fields = { fields: [] };

test('names the button, the program and the window', async () => {
  const t = setup({ at: { el: el(), win: win(), fg: win() }, fields });
  t.click(210, 310);
  const [s] = await t.done();
  assert.equal(defaultTitle(s), 'Click the "Save" button');
  assert.equal(s.app, 'Acme');
  assert.equal(s.pageTitle, 'Orders');
  assert.equal(s.target.selector, 'Button[Name="Save"][AutomationId="btnSave"]');
  assert.equal(s.crop, null);
  assert.equal(s.checkPrivacy, false);
});

test('a click on the second monitor is relative to that monitor', async () => {
  const w = win({ rect: { x: 3900, y: 250, w: 1000, h: 800 } });
  const t = setup({ at: { el: el({ rect: { x: 4000, y: 400, w: 90, h: 30 } }), win: w, fg: w }, fields });
  t.click(4010, 410);
  const [s] = await t.done();
  assert.equal(s.displayId, 'small');
  assert.deepEqual(s.rect, { x: 160, y: 200, w: 90, h: 30 });
  assert.deepEqual(s.viewport, { w: 1920, h: 1080 });
});

test('recording can be limited to one monitor, unless it is gone', async () => {
  const answers = { at: { el: el(), win: win(), fg: win() }, fields };
  const only = setup(answers, { monitor: 'small' });
  only.click(210, 310);
  assert.equal((await only.done()).length, 0);
  const gone = setup(answers, { monitor: 'unplugged' });
  gone.click(210, 310);
  assert.equal((await gone.done()).length, 1);
});

test('typing is read from the field, with Enter folded in', async () => {
  const field = el({ type: 'Edit', name: 'Customer', ref: '2' });
  const t = setup({ focused: { el: field, value: '', fg: win() }, value: { ref: '2', value: 'Jordan' }, fields });
  t.key(K.J); t.key(K.O); t.key(K.Enter);
  const steps = await t.done();
  assert.equal(steps.length, 1);
  assert.equal(defaultTitle(steps[0]), 'Type "Jordan" in the "Customer" field and press Enter');
});

test('secrets are never kept and are blurred', async () => {
  for (const f of [el({ type: 'Edit', name: 'Login', password: true }), el({ type: 'Edit', name: 'API key' })]) {
    const t = setup({ focused: { el: f, value: 'hunter2', fg: win() }, value: { ref: '1', value: 'hunter2' }, fields: { fields: [f] } });
    t.key(K.H);
    const [s] = await t.done();
    assert.equal(s.sensitive, true);
    assert.ok(s.redact.length);
    assert.ok(!JSON.stringify(s).includes('hunter2'));
  }
});

test('a value read from another field is dropped', async () => {
  const t = setup({ focused: { el: el({ type: 'Edit', name: 'Customer', ref: '2' }), value: 'J', fg: win() }, value: { ref: '3', value: 'hunter2' }, fields });
  t.key(K.J);
  assert.equal((await t.done())[0].value, 'J');
});

test('text in an unreadable place is not guessed', async () => {
  const t = setup({ focused: { el: el({ type: 'Document', name: 'Text editor' }), value: null, fg: win() }, fields });
  t.key(K.H); t.key(K.I);
  const [s] = await t.done();
  assert.equal(s.value, null);
  assert.equal(defaultTitle(s), 'Type your text in the "Text editor" document');
});

test('shortcuts, right-clicks, double-clicks and drags', async () => {
  const row = el({ type: 'DataItem', name: 'PO-1', ref: '5' });
  const t = setup({ at: { el: row, win: win(), fg: win() }, focused: { fg: win() }, fields });
  t.key(K.Ctrl, { ctrlKey: true });
  t.key(K.S, { ctrlKey: true });
  t.click(210, 310, { button: 2 });
  t.click(210, 310); t.click(210, 310, { after: 150 }); t.click(210, 310, { after: 150 });
  t.click(210, 400);
  t.s.mousedown({ x: 210, y: 310, button: 1 }); t.s.mouseup({ x: 600, y: 310, button: 1 });
  assert.deepEqual((await t.done()).map(defaultTitle), [
    'Press Ctrl+S', 'Right-click the "PO-1" cell', 'Click the "PO-1" cell', 'Double-click the "PO-1" cell', 'Click the "PO-1" cell', 'Drag across the "PO-1" cell',
  ]);
});

test('two quick clicks on a button stay two clicks', async () => {
  const t = setup({ at: { el: el({ name: 'Next' }), win: win(), fg: win() }, fields });
  t.click(210, 310); t.click(210, 310, { after: 150 });
  assert.deepEqual((await t.done()).map((s) => s.clicks), [undefined, undefined]);
});

test('window screenshots include the menu and its window', async () => {
  const menu = win({ hwnd: 2, title: '', rect: { x: 1650, y: 150, w: 200, h: 180 } });
  const t = setup({ at: { el: el({ type: 'MenuItem', name: 'Export', rect: { x: 1655, y: 200, w: 190, h: 24 } }), win: menu, fg: win() }, fields }, { captureArea: 'window' });
  t.click(1700, 210);
  const [s] = await t.done();
  assert.deepEqual(s.crop, { x: 100, y: 100, w: 1750, h: 1200 });
  assert.equal(s.pageTitle, 'Orders');
});

test('without the helper: point highlight and a privacy flag; no image when every field must be blurred', async () => {
  const t = setup({});
  t.click(500, 500);
  const [s] = await t.done();
  assert.deepEqual(s.rect, { x: 476, y: 476, w: 48, h: 48 });
  assert.equal(s.checkPrivacy, true);
  assert.equal(s.noShot, false);
  const all = setup({}, { redaction: 'all-inputs' });
  all.click(500, 500);
  assert.equal((await all.done())[0].noShot, true);
});
