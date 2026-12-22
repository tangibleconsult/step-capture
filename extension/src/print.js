import { printReady } from 'sc-platform';
import { getGuide } from './db.js';
import { DOC_CSS, guideBodyHTML, renderAnnotated, visibleSteps } from './export.js';

(async () => {
  document.getElementById('doc-css').textContent = DOC_CSS;
  const guide = await getGuide(location.hash.slice(1));
  if (!guide) { document.getElementById('doc').textContent = 'Guide not found.'; return; }
  document.title = guide.title;
  const urls = new Map();
  for (const s of visibleSteps(guide)) {
    const png = await renderAnnotated(s, 1400);
    if (png) urls.set(s.id, URL.createObjectURL(png));
  }
  document.getElementById('doc').innerHTML = guideBodyHTML(guide, (s) => urls.get(s.id));
  document.getElementById('print').onclick = () => print();
  await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
  printReady();
})();
