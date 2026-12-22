// IndexedDB storage shared by the recorders and the library/editor pages.
// Stores: "guides" (guide objects, keyed by id) and "images" (screenshot Blobs, keyed by id).

import { loadSettings, storeSettings } from 'sc-platform';

const DB_NAME = 'stepcapture';
const DB_VERSION = 1;
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('guides')) db.createObjectStore('guides', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('images')) db.createObjectStore('images');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const getGuide = (id) => tx('guides', 'readonly', (s) => s.get(id));
export const putGuide = (guide) => {
  guide.updatedAt = Date.now();
  return tx('guides', 'readwrite', (s) => s.put(guide));
};
export const listGuides = async () => {
  const all = (await tx('guides', 'readonly', (s) => s.getAll())) || [];
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
};
export async function deleteGuide(id) {
  const g = await getGuide(id);
  if (g) for (const st of g.steps) if (st.screenshotId) await deleteImage(st.screenshotId);
  return tx('guides', 'readwrite', (s) => s.delete(id));
}

export const getImage = (id) => tx('images', 'readonly', (s) => s.get(id));
export const putImage = (id, blob) => tx('images', 'readwrite', (s) => s.put(blob, id));
export const deleteImage = (id) => tx('images', 'readwrite', (s) => s.delete(id));

export function newGuide() {
  const now = Date.now();
  return {
    id: uid(),
    title: 'Untitled guide',
    summary: '',
    audience: 'human', // "human" (SOP) or "agent" (AI agent runbook)
    createdAt: now,
    updatedAt: now,
    steps: [],
  };
}

export const DEFAULT_SETTINGS = {
  apiKey: '',
  model: 'claude-opus-5-5',
  redaction: 'sensitive', // "sensitive" | "all-inputs"
  aiImages: true,
  captureArea: 'screen', // desktop only: "screen" (the monitor clicked on) | "window"
  monitor: 'all', // desktop only: "all" or a display id
};

export const getSettings = async () => ({ ...DEFAULT_SETTINGS, ...(await loadSettings()) });
export const saveSettings = storeSettings;
