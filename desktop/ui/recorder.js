// Hidden page that watches the monitors and writes steps. It always holds the newest frame of
// every monitor, so a step shows the screen as it was at the moment of the click.
import { getGuide, putGuide, deleteGuide, newGuide } from '../../extension/src/db.js';
import { addStep } from '../../extension/src/recorder-core.js';
import { announceGuideUpdate } from './platform.js';

const app = window.stepcapture;
const FPS = 10;

let guideId = null;
const screens = new Map(); // display id -> { track, latest }
const grabs = new Map(); // grab id -> Map(display id -> VideoFrame)
let queue = Promise.resolve();

async function watch({ displayId, sourceId, width, height }) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: sourceId, maxWidth: width, maxHeight: height, maxFrameRate: FPS } },
  });
  const [track] = stream.getVideoTracks();
  const screen = { track, latest: null };
  screens.set(displayId, screen);
  const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
  await new Promise((ready) => {
    (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        screen.latest?.close();
        screen.latest = value;
        ready();
      }
      ready();
    })().catch(ready);
    setTimeout(ready, 3000);
  });
  if (!screen.latest) throw new Error('No picture from this monitor.');
}

function unwatch() {
  for (const s of screens.values()) { s.track.stop(); s.latest?.close(); }
  screens.clear();
  for (const g of grabs.values()) for (const f of g.values()) f.close();
  grabs.clear();
}

app.recorder({
  async start(sources) {
    unwatch();
    try {
      await Promise.all(sources.map(watch));
    } catch (e) {
      unwatch();
      throw new Error(`${e.name}: ${e.message}`); // a DOMException can't cross to the preload script
    }
    const guide = newGuide();
    await putGuide(guide);
    guideId = guide.id;
  },

  grab(id) {
    const frames = new Map();
    for (const [displayId, s] of screens) if (s.latest) frames.set(displayId, s.latest.clone());
    grabs.set(id, frames);
  },

  step(raw, grabId) {
    const frames = grabs.get(grabId) || new Map();
    grabs.delete(grabId);
    const id = guideId;
    queue = queue.then(async () => {
      try {
        if (!raw || !id) return;
        const guide = await addStep(id, raw, async () => {
          const frame = !raw.noShot && frames.get(raw.displayId);
          return frame ? createImageBitmap(frame) : null;
        });
        if (guide) { announceGuideUpdate(guide); app.stepCount(guide.steps.length); }
      } finally {
        for (const f of frames.values()) f.close();
      }
    }).catch((e) => console.error('[recorder]', e));
  },

  // Returns the finished guide's id, or null when nothing was recorded.
  async finish() {
    await queue;
    unwatch();
    const guide = await getGuide(guideId);
    guideId = null;
    if (!guide?.steps.length) { if (guide) await deleteGuide(guide.id); return null; }
    const uses = {};
    for (const s of guide.steps) if (s.app) uses[s.app] = (uses[s.app] || 0) + 1;
    const [main] = Object.entries(uses).sort((a, b) => b[1] - a[1]);
    if (main) guide.title = `How to … (${main[0]})`;
    await putGuide(guide);
    return guide.id;
  },
});
