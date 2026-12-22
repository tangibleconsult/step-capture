// Desktop app: windows, recording control, global input, and file/PDF access.
import { app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, protocol, screen, session as webSession, Tray } from 'electron';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { uIOhook, UiohookKey } from 'uiohook-napi';
import { Helper } from './helper.js';
import { Session } from './session.js';
import { loadSettings, storeSettings } from './settings.js';

const ORIGIN = 'app://stepcapture';
const PILL = { width: 330, height: 48 };
const UI = path.join(__dirname, 'ui');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
if (process.env.STEPCAPTURE_DATA) app.setPath('userData', process.env.STEPCAPTURE_DATA); // tests
if (!app.requestSingleInstanceLock()) app.quit();

let mainWindow, recorderWindow, pill, tray, helper;
let recording = null; // the running Session
let busy = false; // starting or stopping
let state = { recording: false, paused: false, count: 0 };

// ---------- windows ----------

const webPreferences = { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true };

function openMain() {
  if (mainWindow) { mainWindow.show(); mainWindow.focus(); return; }
  mainWindow = new BrowserWindow({ width: 1180, height: 860, minWidth: 640, title: 'StepCapture', icon: path.join(__dirname, 'icon.png'), webPreferences });
  mainWindow.loadURL(`${ORIGIN}/editor.html`);
  mainWindow.on('closed', () => { mainWindow = null; if (!state.recording && !busy) app.quit(); });
}

function openPill() {
  const { workArea } = screen.getPrimaryDisplay();
  pill = new BrowserWindow({
    ...PILL, x: workArea.x + workArea.width - PILL.width - 20, y: workArea.y + workArea.height - PILL.height - 20,
    frame: false, resizable: false, maximizable: false, minimizable: false, fullscreenable: false, alwaysOnTop: true, skipTaskbar: true, show: false, webPreferences,
  });
  pill.setAlwaysOnTop(true, 'screen-saver');
  pill.setContentProtection(true); // keeps it out of the screenshots
  pill.loadURL(`${ORIGIN}/pill.html`);
  pill.once('ready-to-show', () => pill?.showInactive());
  pill.on('closed', () => { pill = null; });
}

function setState(next) {
  state = { ...state, ...next };
  for (const w of [mainWindow, pill]) w?.webContents.send('rec:state', state);
  updateTray();
}

function updateTray() {
  tray.setToolTip(state.recording ? 'StepCapture: recording' : 'StepCapture');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: state.recording ? 'Stop recording' : 'Start recording', click: toggleRecording },
    { label: state.paused ? 'Resume' : 'Pause', enabled: state.recording, click: togglePause },
    { type: 'separator' },
    { label: 'Open guides', click: openMain },
    { label: 'Quit', click: () => app.quit() },
  ]));
}

// ---------- monitors ----------

// Input events and the UI helper use physical pixels; Electron uses scaled ones.
const nativeRect = (rect) => (process.platform === 'win32' ? screen.dipToScreenRect(null, rect) : rect);
const toBox = (r) => ({ x: r.x, y: r.y, w: r.width, h: r.height });
const displays = () => screen.getAllDisplays().map((d) => ({ id: String(d.id), bounds: toBox(nativeRect(d.bounds)) }));

async function captureSources() {
  const found = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  const all = screen.getAllDisplays();
  return all.map((d, i) => {
    const source = found.find((s) => s.display_id === String(d.id)) || (found.length === all.length ? found[i] : null);
    if (!source) throw new Error(`Monitor ${i + 1} can't be captured.`);
    return { displayId: String(d.id), sourceId: source.id, width: Math.ceil(d.size.width * d.scaleFactor), height: Math.ceil(d.size.height * d.scaleFactor) };
  });
}

// ---------- recording ----------

function call(channel, ...args) {
  return new Promise((resolve, reject) => {
    ipcMain.once(`${channel}:done`, (_e, r) => (r.ok ? resolve(r.result) : reject(new Error(r.error))));
    recorderWindow.webContents.send(channel, ...args);
  });
}

async function start() {
  await call('recorder:start', await captureSources());
  let grabId = 0;
  const toRecorder = (...args) => recorderWindow.webContents.send(...args);
  recording = new Session({
    helper, displays,
    settings: { redaction: 'sensitive', captureArea: 'screen', monitor: 'all', ...loadSettings() },
    grab: () => { toRecorder('recorder:grab', ++grabId); return grabId; },
    emit: (raw, id) => toRecorder('recorder:step', raw, id),
    isOwn: (x, y) => BrowserWindow.getAllWindows().some((w) => {
      if (!w.isVisible() || w.isMinimized() || (w !== pill && !w.isFocused())) return false;
      const b = toBox(nativeRect(w.getBounds()));
      return x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h;
    }),
    isShortcut: (e) => e.keycode === UiohookKey.R && e.altKey && e.ctrlKey,
  });
  await helper.warmUp();
  mainWindow?.minimize();
  openPill();
  uIOhook.start(); // global input is only watched while recording
  setState({ recording: true, paused: false, count: 0 });
}

async function stop() {
  uIOhook.stop();
  const finished = recording;
  recording = null;
  await finished.finishAll();
  const guideId = await call('recorder:finish');
  pill?.destroy();
  setState({ recording: false, paused: false });
  const isNew = !mainWindow;
  openMain();
  const tell = () => (guideId ? mainWindow.webContents.send('open-guide', guideId) : mainWindow.webContents.send('notice', 'Nothing was recorded.'));
  if (isNew) mainWindow.webContents.once('did-finish-load', tell); else { mainWindow.restore(); tell(); }
}

async function toggleRecording() {
  if (busy) return;
  busy = true;
  try {
    await (state.recording ? stop() : start());
  } catch (e) {
    console.error(e);
    dialog.showErrorBox('StepCapture', `${state.recording ? 'The recording could not be finished' : 'Recording could not start'}: ${e.message}`);
  } finally { busy = false; }
}

async function togglePause() {
  if (!state.recording) return;
  const paused = !state.paused;
  if (paused) recording.flushTyping();
  setState({ paused });
}

for (const type of ['mousedown', 'mouseup', 'keydown', 'keyup']) {
  uIOhook.on(type, (e) => { if (recording && !state.paused) recording[type](e); });
}

// ---------- requests from the pages ----------

const trusted = (e) => e.senderFrame?.url.startsWith(`${ORIGIN}/`);
const handle = (channel, fn) => ipcMain.handle(channel, (e, ...args) => { if (!trusted(e)) throw new Error('Not allowed'); return fn(...args); });

handle('settings:load', loadSettings);
handle('settings:store', storeSettings);
handle('rec:get-state', () => state);
handle('monitors:list', () => screen.getAllDisplays().map((d, i) => ({
  id: String(d.id),
  name: `Monitor ${i + 1}${d.label ? `: ${d.label}` : ''} (${Math.round(d.size.width * d.scaleFactor)}×${Math.round(d.size.height * d.scaleFactor)}${d.id === screen.getPrimaryDisplay().id ? ', main' : ''})`,
})));
handle('pdf:export', async (guideId, filename) => {
  const { filePath } = await dialog.showSaveDialog(mainWindow, { defaultPath: filename, filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  if (filePath) await writeFile(filePath, await renderPdf(guideId));
});
ipcMain.on('rec:toggle', toggleRecording);
ipcMain.on('rec:pause', togglePause);
ipcMain.on('recorder:count', (_e, count) => setState({ count }));

async function renderPdf(guideId) {
  const win = new BrowserWindow({ show: false, webPreferences });
  try {
    const ready = new Promise((resolve) => win.webContents.ipc.once('pdf:ready', resolve));
    await win.loadURL(`${ORIGIN}/print.html#${encodeURIComponent(guideId)}`);
    await ready;
    return await win.webContents.printToPDF({ printBackground: true, pageSize: 'Letter', margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 } });
  } finally { win.destroy(); }
}

// ---------- startup ----------

function helperPath() {
  if (process.env.STEPCAPTURE_HELPER) return process.env.STEPCAPTURE_HELPER; // tests
  const name = 'ui-helper.exe';
  const file = app.isPackaged ? path.join(process.resourcesPath, name) : path.join(app.getAppPath(), 'desktop/native/bin', name);
  return existsSync(file) ? file : null;
}

app.on('second-instance', openMain);
app.on('window-all-closed', () => {});
app.on('will-quit', () => { globalShortcut.unregisterAll(); if (recording) uIOhook.stop(); helper?.stop(); });

app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (e) => { if (!e.url.startsWith(`${ORIGIN}/`)) e.preventDefault(); });
});

app.whenReady().then(async () => {
  protocol.handle('app', (request) => {
    const file = path.join(UI, path.normalize(decodeURIComponent(new URL(request.url).pathname)));
    if (!file.startsWith(UI + path.sep)) return new Response(null, { status: 403 });
    return net.fetch(pathToFileURL(file).href);
  });
  webSession.defaultSession.webRequest.onHeadersReceived({ urls: [`${ORIGIN}/*`] }, (d, done) => done({
    responseHeaders: { ...d.responseHeaders, 'Content-Security-Policy': ["default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' https://api.anthropic.com blob: data:"] },
  }));
  // Only the hidden recorder page may use the screen.
  webSession.defaultSession.setPermissionRequestHandler((contents, permission, done) => done(['media', 'display-capture'].includes(permission) && contents === recorderWindow?.webContents));

  helper = new Helper(helperPath());
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 18, height: 18 }));
  updateTray();
  if (!globalShortcut.register('Control+Alt+R', toggleRecording)) console.warn('The recording shortcut is used by another program.');

  recorderWindow = new BrowserWindow({ show: false, webPreferences: { ...webPreferences, backgroundThrottling: false } });
  const ready = new Promise((resolve) => ipcMain.once('recorder:ready', resolve));
  recorderWindow.loadURL(`${ORIGIN}/recorder.html`);
  await ready;
  openMain();
  helper.warmUp(); // so that Record starts quickly
});
