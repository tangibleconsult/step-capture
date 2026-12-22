// The only bridge between the pages and the main process.
import { contextBridge, ipcRenderer } from 'electron';

const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, ...args) => fn(...args));

contextBridge.exposeInMainWorld('stepcapture', {
  shortcutLabel: 'Ctrl+Alt+R',
  loadSettings: () => ipcRenderer.invoke('settings:load'),
  storeSettings: (settings) => ipcRenderer.invoke('settings:store', settings),
  listMonitors: () => ipcRenderer.invoke('monitors:list'),
  exportPdf: (guideId, filename) => ipcRenderer.invoke('pdf:export', guideId, filename),
  printReady: () => ipcRenderer.send('pdf:ready'),

  toggleRecording: () => ipcRenderer.send('rec:toggle'),
  togglePause: () => ipcRenderer.send('rec:pause'),
  onState: (fn) => { on('rec:state')(fn); ipcRenderer.invoke('rec:get-state').then(fn); },
  onOpenGuide: on('open-guide'),
  onNotice: on('notice'),

  // Recorder page only: the main process drives these handlers.
  recorder: ({ start, grab, step, finish }) => {
    const answer = (channel, fn) => ipcRenderer.on(channel, async (_e, ...args) => {
      try { ipcRenderer.send(`${channel}:done`, { ok: true, result: await fn(...args) }); }
      catch (e) { ipcRenderer.send(`${channel}:done`, { ok: false, error: e?.message || e?.name || String(e) }); }
    });
    answer('recorder:start', start);
    answer('recorder:finish', finish);
    on('recorder:grab')(grab);
    on('recorder:step')(step);
    ipcRenderer.send('recorder:ready');
  },
  stepCount: (n) => ipcRenderer.send('recorder:count', n),
});
