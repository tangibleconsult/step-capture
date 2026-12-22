// What the shared pages (library, editor, print view) need from their host.
// This is the Chrome version; the desktop build swaps in desktop/ui/platform.js.

export const isDesktop = false;

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return settings || {};
}
export const storeSettings = (settings) => chrome.storage.local.set({ settings });

// Opens the print view, where the browser's own dialog saves the PDF.
export async function exportPdf(guide) {
  await chrome.tabs.create({ url: chrome.runtime.getURL(`print.html#${guide.id}`) });
}
export function printReady() {
  setTimeout(() => print(), 300);
}

export function onGuideUpdated(fn) {
  chrome.runtime.onMessage.addListener((m) => { if (m.type === 'sc:guide-updated') fn(m); });
}

export const listMonitors = async () => [];
