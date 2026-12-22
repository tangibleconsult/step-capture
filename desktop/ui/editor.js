// The shared editor plus the desktop recording button.
import '../../extension/src/editor.js';

const app = window.stepcapture;
const btn = document.getElementById('btn-record');

document.getElementById('record-key').textContent = app.shortcutLabel;
btn.onclick = () => app.toggleRecording();
app.onState((s) => { btn.textContent = s.recording ? '■ Stop recording' : '● Record'; });
app.onOpenGuide((id) => { if (location.hash === `#${id}`) location.reload(); else location.hash = id; });
app.onNotice((text) => {
  const t = document.getElementById('toast');
  t.textContent = text;
  t.hidden = false;
  setTimeout(() => { t.hidden = true; }, 6000);
});
