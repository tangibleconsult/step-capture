// Settings on disk. The API key is encrypted with the operating system's key store.
import { app, safeStorage } from 'electron';
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';

const file = () => path.join(app.getPath('userData'), 'settings.json');

export function loadSettings() {
  let saved;
  try { saved = JSON.parse(readFileSync(file(), 'utf8')); } catch { return {}; }
  const { encryptedKey, ...settings } = saved;
  if (encryptedKey) {
    try { settings.apiKey = safeStorage.decryptString(Buffer.from(encryptedKey, 'base64')); } catch { /* another user or machine: ask again */ }
  }
  return settings;
}

export function storeSettings({ apiKey, ...settings }) {
  if (apiKey) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer cannot store the API key securely.');
    settings.encryptedKey = safeStorage.encryptString(apiKey).toString('base64');
  }
  writeFileSync(`${file()}.tmp`, JSON.stringify(settings, null, 2), { mode: 0o600 });
  renameSync(`${file()}.tmp`, file());
}
