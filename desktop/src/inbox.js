// Files on their way from a phone to this computer, for the little panel with their Cancel buttons.
// No Electron in here, so tests can run it directly.
const { EventEmitter } = require('events');

class Inbox extends EventEmitter {
  /**
   * @param after how long a file has to take before it is worth a panel, in milliseconds
   * @param every how often the numbers change. Nobody reads faster, and each change costs power.
   */
  constructor({ server, after = 1500, every = 1000 }) {
    super();
    Object.assign(this, { server, after, every, timer: null, shown: '', marks: new Map(), pictures: new Map() });
    server.on('carry', (e) => {
      if (e.phase !== 'start' || !e.thumb) return;
      this.pictures.set(e.xfer, e.thumb);
      if (this.pictures.size > 12) this.pictures.delete(this.pictures.keys().next().value);
    });
    server.on('progress', () => { this.timer ??= setInterval(() => this.look(), this.every); });
    for (const end of ['landed', 'failed']) server.on(end, ({ xfer }) => { this.pictures.delete(xfer); if (this.shown) this.look(); });
  }

  cancel(xfer) { this.server.cancel(xfer); }

  look() {
    const files = this.state();
    if (!this.server.transfers.size) { clearInterval(this.timer); this.timer = null; this.marks.clear(); }
    if (!files.length && !this.shown) return;
    const before = this.shown;
    this.shown = files.map((f) => f.xfer).join();
    this.emit('changed', files, before !== this.shown);
  }

  /** Everything the panel shows: the files that have been let go and are still taking their time. */
  state() {
    const now = Date.now();
    return this.server.incoming().filter((f) => now - f.since >= this.after).map(({ since, ...f }) => (
      { ...f, left: f.waiting ? null : this.left(f, now), thumb: this.pictures.get(f.xfer) ?? null }));
  }

  /** Seconds until it is here, going by the last few. Null until that means something. */
  left({ xfer, got, size }, now) {
    const marks = this.marks.get(xfer) ?? [];
    this.marks.set(xfer, marks);
    if (now - (marks.at(-1)?.now ?? 0) >= this.every / 2) marks.push({ now, got });
    if (marks.length > 8) marks.shift();
    const [from, to] = [marks[0], marks.at(-1)];
    const speed = (to.got - from.got) / (to.now - from.now);
    return marks.length > 2 && speed > 0 ? (size - got) / speed / 1000 : null;
  }

  stop() { clearInterval(this.timer); this.timer = null; }
}

module.exports = { Inbox };
