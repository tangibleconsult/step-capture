import { listGuides } from './db.js';

const $ = (id) => document.getElementById(id);
const editorUrl = (id) => chrome.runtime.getURL('editor.html' + (id ? '#' + id : ''));

async function render() {
  const rec = await chrome.runtime.sendMessage({ type: 'sc:get-state' });
  $('idle').hidden = rec.recording;
  $('active').hidden = !rec.recording;
  $('status').textContent = rec.recording ? (rec.paused ? 'Paused' : 'Recording') : 'Idle';
  $('status').classList.toggle('rec', rec.recording && !rec.paused);
  $('pause').textContent = rec.paused ? 'Resume' : 'Pause';
  const guides = await listGuides();
  if (rec.recording) {
    const g = guides.find((x) => x.id === rec.guideId);
    $('count').textContent = g ? g.steps.length : 0;
  }
  const ul = $('recent');
  ul.innerHTML = '';
  for (const g of guides.filter((x) => x.id !== rec.guideId).slice(0, 5)) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.href = '#';
    a.textContent = g.title;
    const s = document.createElement('small');
    s.textContent = ` · ${g.steps.length} steps`;
    a.append(s);
    a.onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: editorUrl(g.id) }); };
    li.append(a);
    ul.append(li);
  }
  if (!ul.children.length) ul.innerHTML = '<li><small>No guides yet.</small></li>';
  return rec;
}

$('start').onclick = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await chrome.runtime.sendMessage({ type: 'sc:start', tab: { url: tab?.url, title: tab?.title, windowId: tab?.windowId, id: tab?.id } });
  window.close();
};
$('stop').onclick = async () => { await chrome.runtime.sendMessage({ type: 'sc:stop' }); window.close(); };
$('pause').onclick = async () => {
  const rec = await chrome.runtime.sendMessage({ type: 'sc:get-state' });
  await chrome.runtime.sendMessage({ type: 'sc:pause', paused: !rec.paused });
  render();
};
$('library').onclick = () => chrome.tabs.create({ url: editorUrl() });

chrome.runtime.onMessage.addListener((m) => { if (m.type === 'sc:guide-updated') render(); });
render();
