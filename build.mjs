// Bundles the extension into dist/ (load it in Chrome via chrome://extensions > Load unpacked).
import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const watch = process.argv.includes('--watch');
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });
cpSync('extension/manifest.json', 'dist/manifest.json');
cpSync('extension/icons', 'dist/icons', { recursive: true });
for (const f of ['popup.html', 'popup.css', 'editor.html', 'editor.css', 'print.html']) cpSync(`extension/src/${f}`, `dist/${f}`);

const common = { bundle: true, target: 'chrome120', minify: !watch, sourcemap: 'linked', logLevel: 'info' };
const ctxs = await Promise.all([
  esbuild.context({ ...common, entryPoints: ['extension/src/content.js'], outfile: 'dist/content.js', format: 'iife' }),
  esbuild.context({ ...common, entryPoints: { background: 'extension/src/background.js', popup: 'extension/src/popup.js', editor: 'extension/src/editor.js', print: 'extension/src/print.js' }, outdir: 'dist', format: 'esm' }),
]);
if (watch) await Promise.all(ctxs.map((c) => c.watch()));
else { await Promise.all(ctxs.map((c) => c.rebuild())); await Promise.all(ctxs.map((c) => c.dispose())); }
