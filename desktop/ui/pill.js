// The small always-on-top window with the recording controls.
const app = window.stepcapture;
const $ = (id) => document.getElementById(id);

app.onState((s) => {
  document.body.classList.toggle('paused', s.paused);
  $('pause').textContent = s.paused ? 'Resume' : 'Pause';
  $('status').textContent = `${s.paused ? 'Paused' : 'Recording'} · ${s.count} step${s.count === 1 ? '' : 's'}`;
});
$('pause').onclick = () => app.togglePause();
$('stop').onclick = () => app.toggleRecording();
