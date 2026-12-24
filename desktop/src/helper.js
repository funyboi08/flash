// Talks to native/helper.swift: the Bluetooth beacon, the icon in Finder's toolbar and the direct link.
const { execFile, spawn } = require('child_process');

/** Says over Bluetooth where this computer is, for Wi-Fi that keeps devices from finding each other. */
class Beacon {
  constructor(helper, onChange) { Object.assign(this, { helper, onChange, state: 'off', line: 'off', child: null, broken: false, said: false }); }

  show(line) {
    line ??= 'off';
    if (line === this.line || this.broken) return;
    this.line = line;
    if (!this.child) {
      if (line === 'off') return;
      this.child = spawn(this.helper, ['beacon'], { stdio: ['pipe', 'pipe', 'ignore'] });
      this.child.stdin.on('error', () => {});
      this.child.stdout.on('data', (d) => this.set(String(d).trim().split('\n').at(-1).split(' ')[0]));
      this.child.on('error', () => this.gone());
      this.child.on('exit', () => this.gone());
    }
    this.child.stdin.write(`${line}\n`);
    if (line === 'off') this.set('off');
  }

  /** [said]: macOS has been asked and answered, whatever the answer. */
  set(state) {
    const first = this.line !== 'off' && !this.said;
    if (first) this.said = true;
    if (state !== this.state || first) { this.state = state; this.onChange(); }
  }
  gone() { if (this.child) { this.child = null; this.broken = true; this.said = true; this.set('unavailable'); } }
  stop() { const c = this.child; this.child = null; c?.kill(); }
}

/** [button] is the little app that stands in Finder's toolbar for [app], see native/button.swift. */
const finder = (helper, action, app, button) => new Promise((ok) => {
  execFile(helper, ['finder', action, app, button], { timeout: 8000 }, (_e, out) => ok(String(out).trim() || 'failed'));
});

/** Joins a phone's own Wi-Fi and, whatever happens, comes back afterwards. See direct.js. */
const joinWifi = (helper) => spawn(helper, ['join'], { stdio: ['pipe', 'pipe', 'ignore'], detached: true });

module.exports = { Beacon, finder, joinWifi };
