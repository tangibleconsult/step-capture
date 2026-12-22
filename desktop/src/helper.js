// Client for the native UI helper (desktop/native). Every call resolves, to null when the
// helper is missing, slow or failing, so recording carries on without control names.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export class Helper {
  #file; #args; #child = null; #pending = new Map(); #id = 0; #crashes = 0;

  constructor(file, args = []) { this.#file = file; this.#args = args; }

  start() {
    if (!this.#file || this.#child || this.#crashes > 5) return;
    const child = spawn(this.#file, this.#args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.#child = child;
    const gone = () => {
      if (this.#child !== child) return;
      this.#child = null;
      this.#crashes++;
      for (const { done } of this.#pending.values()) done(null);
    };
    child.on('error', gone);
    child.on('exit', gone);
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.error) console.warn('[helper]', this.#pending.get(msg.id)?.cmd, msg.error);
      this.#pending.get(msg.id)?.done(msg);
    });
  }

  stop() {
    const child = this.#child;
    this.#child = null;
    for (const { done } of this.#pending.values()) done(null);
    child?.kill();
  }

  // The first answers after launch take seconds while Windows loads UI Automation. Wait for them
  // before recording, or the first steps would have no names.
  async warmUp() {
    await Promise.all([this.request('focused', {}, 15000), this.request('at', { x: 1, y: 1 }, 15000)]);
  }

  request(cmd, args = {}, timeout = 3000) {
    this.start();
    if (!this.#child) return Promise.resolve(null);
    const id = ++this.#id;
    return new Promise((resolve) => {
      const done = (msg) => { clearTimeout(timer); this.#pending.delete(id); resolve(msg); };
      const timer = setTimeout(done, timeout, null);
      this.#pending.set(id, { cmd, done });
      this.#child.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n');
    });
  }
}
