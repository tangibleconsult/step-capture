// Builds the Chrome extension into dist/ (load it in Chrome via chrome://extensions > Load unpacked)
// and, with --desktop, the desktop app into dist-desktop/. Both share the pages in extension/src.
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const watch = process.argv.includes('--watch');
const desktop = process.argv.includes('--desktop');
const out = desktop ? 'dist-desktop' : 'dist';
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const common = {
  bundle: true, minify: !watch, sourcemap: 'linked', logLevel: 'info', target: 'chrome120',
  alias: { 'sc-platform': path.resolve(desktop ? 'desktop/ui/platform.js' : 'extension/src/platform.js') },
};
const src = (names) => Object.fromEntries(names.map((n) => [n, `extension/src/${n}.js`]));
const copy = (from, to, names) => { for (const f of names) cpSync(`${from}/${f}`, `${to}/${f}`); };

let builds;
if (desktop) {
  const ui = `${out}/ui`;
  mkdirSync(ui);
  copy('extension/src', ui, ['editor.html', 'editor.css', 'print.html']);
  copy('desktop/ui', ui, ['pill.html', 'recorder.html']);
  cpSync('desktop/icon.png', `${out}/icon.png`);
  const node = { ...common, target: 'node22', platform: 'node', format: 'cjs', external: ['electron', 'uiohook-napi'] };
  builds = [
    { ...node, entryPoints: { main: 'desktop/src/main.js', preload: 'desktop/src/preload.js' }, outdir: out, outExtension: { '.js': '.cjs' } },
    { ...common, entryPoints: { ...src(['print']), editor: 'desktop/ui/editor.js', pill: 'desktop/ui/pill.js', recorder: 'desktop/ui/recorder.js' }, outdir: ui, format: 'esm' },
  ];
} else {
  cpSync('extension/manifest.json', `${out}/manifest.json`);
  cpSync('extension/icons', `${out}/icons`, { recursive: true });
  copy('extension/src', out, ['popup.html', 'popup.css', 'editor.html', 'editor.css', 'print.html']);
  builds = [
    { ...common, entryPoints: ['extension/src/content.js'], outfile: `${out}/content.js`, format: 'iife' },
    { ...common, entryPoints: src(['background', 'popup', 'editor', 'print']), outdir: out, format: 'esm' },
  ];
}

const ctxs = await Promise.all(builds.map((b) => esbuild.context(b)));
if (watch) await Promise.all(ctxs.map((c) => c.watch()));
else { await Promise.all(ctxs.map((c) => c.rebuild())); await Promise.all(ctxs.map((c) => c.dispose())); }
