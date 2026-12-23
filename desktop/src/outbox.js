// Files on their way from this computer to a phone. One at a time, in order.
// No Electron in here, so tests can run it directly.
const { EventEmitter } = require('events');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/** Folders travel as a zip, made by the same tool Finder's Compress uses. */
function zip(folder, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-zip-'));
  const file = path.join(dir, `${name}.zip`);
  const clean = () => fs.rmSync(dir, { recursive: true, force: true });
  let child;
  const done = new Promise((ok, no) => {
    child = execFile('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', folder, file], (e) => (e ? no(new Error('This folder can’t be compressed.')) : ok(file)));
  });
  return { done, clean, cancel: () => child.kill() };
}

class Outbox extends EventEmitter {
  /** @param picture gives a small base64 picture of a file, or null */
  constructor({ server, picture = async () => null }) {
    super();
    Object.assign(this, { server, picture });
    this.reset();
    server.on('changed', () => { if (this.queue.length && !this.now) this.next(); });
  }

  reset() {
    this.queue = [];
    this.now = null;
    this.sent = [];
    this.failed = [];
    this.phone = null;
    this.ms = 0;
  }

  get busy() { return this.queue.length > 0 || this.now !== null; }

  async add(paths) {
    const items = await Promise.all([...new Set(paths)].map(async (p) => {
      const item = { path: p, name: path.basename(p), size: 0, folder: false };
      try {
        const s = await fs.promises.stat(p);
        item.folder = s.isDirectory();
        if (!item.folder) { item.size = s.size; await fs.promises.access(p, fs.constants.R_OK); }
      } catch { item.problem = 'This file can’t be opened.'; }
      return item;
    }));
    if (!items.length) return;
    if (!this.busy) this.reset();
    this.failed.push(...items.filter((i) => i.problem));
    this.queue.push(...items.filter((i) => !i.problem));
    this.next();
  }

  choose(id) {
    this.phone = this.server.receivers().find((p) => p.id === id) ?? null;
    if (!this.now) this.next();
  }

  retry() {
    const again = this.failed.map((i) => i.path);
    this.reset();
    return this.add(again);
  }

  cancel() {
    const now = this.now;
    this.reset();
    now?.stop?.();
    this.tell();
  }

  next() {
    if (this.now || !this.queue.length) return this.tell();
    const phones = this.server.receivers();
    if (!phones.some((p) => p.id === this.phone?.id)) this.phone = phones.length === 1 ? phones[0] : null;
    if (this.phone) this.send(this.queue.shift());
    else this.tell();
  }

  async send(item) {
    this.now = item;
    this.tell();
    const alive = () => this.now === item;
    let packed = null;
    try {
      item.thumb = await this.picture(item.path).catch(() => null);
      if (!alive()) return;
      let { path: file, name } = item;
      if (item.folder) {
        item.packing = true;
        this.tell();
        packed = zip(item.path, item.name);
        item.stop = packed.cancel;
        file = await packed.done;
        if (!alive()) return;
        name = path.basename(file);
        item.size = (await fs.promises.stat(file)).size;
        item.packing = false;
      }
      item.got = 0;
      this.tell();
      const trip = this.server.deliver(this.phone.id, { path: file, name, size: item.size, thumb: item.thumb }, (got) => {
        item.got = got;
        if (alive()) this.tell();
      });
      item.stop = trip.cancel;
      const ms = await trip.done;
      if (!alive()) return;
      this.ms += ms;
      this.sent.push(item);
      this.emit('sent', { name, file: item.path, size: item.size, ms, at: Date.now(), to: this.phone.name });
    } catch (e) {
      if (alive() && e.lost) this.queue.unshift(item); // it goes out when the phone is back
      else if (alive()) this.failed.push({ ...item, problem: e.message });
    } finally {
      packed?.clean();
    }
    if (!alive()) return;
    this.now = null;
    this.next();
  }

  tell() { this.emit('changed', this.state()); }

  /** Everything the little panel shows. */
  state() {
    const all = [...this.sent, ...(this.now ? [this.now] : []), ...this.queue];
    const sum = (list) => list.reduce((n, i) => n + i.size, 0);
    const base = {
      phone: this.phone?.name ?? null, count: all.length, index: this.sent.length + 1, total: sum(all),
      got: sum(this.sent) + (this.now?.got ?? 0), ms: this.ms, name: this.now?.name ?? all[0]?.name ?? this.failed[0]?.name,
      thumb: this.now?.thumb ?? this.sent.at(-1)?.thumb ?? null,
    };
    if (this.now) return { ...base, stage: this.now.packing ? 'packing' : 'sending' };
    if (this.queue.length) {
      const phones = this.server.receivers();
      return phones.length > 1 ? { ...base, stage: 'choose', phones: phones.map(({ id, name }) => ({ id, name })) }
        : { ...base, stage: 'waiting', old: this.server.online.size > 0 };
    }
    if (this.failed.length) return { ...base, stage: 'failed', message: this.failed.at(-1).problem, lost: this.failed.length };
    return { ...base, stage: this.sent.length ? 'done' : 'empty' };
  }
}

module.exports = { Outbox };
