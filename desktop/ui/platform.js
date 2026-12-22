// Desktop counterpart of extension/src/platform.js. window.stepcapture comes from the preload script.
const app = window.stepcapture;
const updates = new BroadcastChannel('guide-updated');

export const isDesktop = true;
export const loadSettings = () => app.loadSettings();
export const storeSettings = (settings) => app.storeSettings(settings);
export const listMonitors = () => app.listMonitors();

export async function exportPdf(guide, filename) {
  await app.exportPdf(guide.id, filename);
}
export const printReady = () => app.printReady();

export const onGuideUpdated = (fn) => updates.addEventListener('message', (e) => fn(e.data));
export const announceGuideUpdate = (guide) => updates.postMessage({ guideId: guide.id, count: guide.steps.length });
