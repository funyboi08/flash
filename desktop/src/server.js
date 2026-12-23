// The receiving side of Flash. No Electron in here, so tests can run it directly.
//
// Phones talk to it over TLS 1.3. Every connection starts with JSON lines:
//   phone  {"t":"hello","v":1,"phone":{id,name,platform},"token"?}
//   here   {"t":"hello","v":1,"id","name","paired"}
// A control connection then sends "pair", "ping" and "carry" lines. A file
// connection sends {"t":"file","xfer","name","size"} followed by the raw bytes.
//
// Bytes start flowing the moment a card is picked up, into a hidden file. Only a
// "drop" makes the file appear in the save folder; anything else deletes it.
//
// Files go the other way too. The control connection gets {"t":"offer","xfer",...};
// the phone opens a connection, sends {"t":"get","xfer"}, receives {"t":"file","size"}
// and the raw bytes, and answers "got" once it has saved them.
//
// A file survives a lost connection. The phone sends the same "file" line again with
// "resume" and is told how much is already here: {"t":"have","xfer","got"}. When fetching,
// it says how much it has: {"t":"get","xfer","from"}. direct.js relies on this.
const { EventEmitter } = require('events');
const os = require('os');
const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const tls = require('tls');
const {
  PORT, DISCOVERY_PORT, localAddress, broadcastAddresses, routerAddress, codeFor, safeName, moveInto,
} = require('./net');

const VERSION = 1;
const LINE_LIMIT_NEW = 8 * 1024;          // before a phone has proved who it is
const LINE_LIMIT_PAIRED = 2 * 1024 * 1024; // carries a preview picture
const HELLO_TIMEOUT = 10_000;
const IDLE_TIMEOUT = 45_000;
const QUIET_TIMEOUT = 150_000; // a phone in the background only answers, about once a minute
const QUIET_PING = 50_000;
const DENY_COOLDOWN = 15_000;
const OFFER_TIMEOUT = 20_000;
const RESUME_TIMEOUT = 90_000; // how long half a file waits for its phone to come back
const EVERYONE = '255.255.255.255';
const STOPPED = 'It was cancelled on the computer.';
const PART = /^\.flash-[\w-]+\.part$/;

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sameHash = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const text = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
const num = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+v) ? +v : 0));
const EDGES = new Set(['left', 'right', 'top', 'bottom']);

async function createIdentity() {
  const selfsigned = require('selfsigned');
  const now = Date.now();
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'Flash' }], {
    keyType: 'ec', curve: 'P-256', algorithm: 'sha256',
    notBeforeDate: new Date(now - 864e5), notAfterDate: new Date(now + 20 * 365 * 864e5),
  });
  return { id: crypto.randomUUID(), key: pems.private, cert: pems.cert };
}

/** Milliseconds between two looks at how far a file is. Nobody sees a big one move twelve times a second. */
const pulse = (size) => (size > 100_000_000 ? 250 : 80);

class FlashServer extends EventEmitter {
  /**
   * @param settings live object: name, saveDir, discoverable, phones[]
   * @param identity from createIdentity()
   * @param save     called after phones[] changes
   */
  constructor({ settings, identity, save = () => {}, port = PORT, discoveryPort = DISCOVERY_PORT }) {
    super();
    Object.assign(this, { settings, identity, save, wantedPort: port, discoveryPort });
    this.sockets = new Set();
    this.online = new Map();   // phone id -> control connection
    this.transfers = new Map(); // xfer id -> transfer
    this.drops = new Map();    // xfer id -> time, for drops that beat their file connection
    this.offers = new Map();   // xfer id -> a file on its way to a phone
    this.saved = new Map();    // xfer id -> a file that landed lately, in case the phone did not hear
    this.stopped = new Map();  // xfer id -> time, for files cancelled here whose phone may not have heard
    this.offerTimeout = OFFER_TIMEOUT;
    this.resumeTimeout = RESUME_TIMEOUT;
    this.offerAgain = 3000;
    this.canDirect = () => false; // whether this computer can join a phone's own Wi-Fi
    this.away = false;         // changing Wi-Fi; see direct.js for why nobody may find this computer meanwhile
    this.blocked = false;      // macOS is keeping Flash from reaching other devices
    this.pairing = null;
    this.denied = new Map();
  }

  async start() {
    this.cleanParts();
    this.tls = tls.createServer({
      key: this.identity.key, cert: this.identity.cert, minVersion: 'TLSv1.3',
      ciphers: 'TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256',
      honorCipherOrder: true, handshakeTimeout: HELLO_TIMEOUT, highWaterMark: 1024 * 1024,
    }, (s) => this.accept(s));
    this.tls.on('tlsClientError', () => {});
    this.tls.maxConnections = 64;
    const listen = (port) => new Promise((ok, no) => {
      this.tls.once('error', no);
      this.tls.listen(port, '0.0.0.0', () => { this.tls.off('error', no); ok(); });
    });
    try { await listen(this.wantedPort); } catch (e) {
      if (e.code !== 'EADDRINUSE') throw e;
      await listen(0);
    }
    this.tls.on('error', (e) => this.emit('problem', e.message));
    this.port = this.tls.address().port;
    this.startDiscovery();
    this.address = localAddress();
    this.watch = setInterval(() => {
      if (!this.look() && this.blocked) this.announce(); // see whether it has been allowed since
      this.keepAlive();
      for (const [k, at] of this.drops) if (Date.now() - at > 60_000) this.drops.delete(k);
      for (const [k, at] of this.stopped) if (Date.now() - at > 10 * 60_000) this.stopped.delete(k);
      for (const [k, l] of this.saved) if (Date.now() - l.at > 10 * 60_000) this.saved.delete(k);
    }, 4000);
    this.watch.unref();
    this.announce();
    return this;
  }

  stop() {
    clearInterval(this.watch);
    this.udp?.close();
    this.udp = null;
    for (const t of this.transfers.values()) this.abandon(t);
    for (const o of this.offers.values()) o.resume = false;
    for (const s of this.sockets) s.destroy();
    this.tls?.close();
  }

  /** Notices a new address and tells phones about it. True if there was one. */
  look() {
    const now = localAddress();
    if (now === this.address) return false;
    this.address = now;
    this.emit('changed');
    this.announce();
    return true;
  }

  /** After a deliberate change of Wi-Fi, connections made over the old one are dead but don't know it yet. */
  dropStale() {
    const mine = new Set(Object.values(os.networkInterfaces()).flat().map((a) => a.address));
    for (const s of this.sockets) if (!mine.has(s.localAddress?.replace(/^::ffff:/, ''))) s.destroy();
  }

  /** Something in progress that a sleeping computer would interrupt. */
  get busy() { return this.transfers.size > 0 || this.offers.size > 0; }

  /** Six digits for the phone's "Enter code" box, when they would lead here. */
  get code() {
    return this.address && this.port === PORT ? codeFor(this.address) : null;
  }

  // Phones shout "who is there?" on the Wi-Fi; answer only the one that asked.
  startDiscovery() {
    const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('error', (e) => { this.emit('problem', `Discovery: ${e.message}`); try { udp.close(); } catch {} });
    udp.on('message', (data, from) => {
      if (data.length > 512 || this.away) return;
      let q;
      try { q = JSON.parse(data); } catch { return; }
      if (q?.flash !== VERSION || q.q !== 'find') return;
      if (!this.settings.discoverable && q.want !== this.identity.id) return;
      const reply = { flash: VERSION, id: this.identity.id, name: this.settings.name, port: this.port };
      udp.send(JSON.stringify(reply), from.port, from.address, () => {});
    });
    udp.bind(this.discoveryPort, '0.0.0.0', () => { try { udp.setBroadcast(true); } catch {} });
    this.udp = udp;
  }

  /**
   * "Here I am": sent when Flash starts, the network changes or the computer wakes, so
   * a phone that is looking does not have to wait. It goes to paired phones, to the router
   * (a phone, when this computer uses its hotspot) and, unless hidden, to everyone.
   * It is also what makes macOS ask whether Flash may use the local network at all.
   */
  async announce() {
    const port = this.announcePort ?? this.discoveryPort;
    if (!this.udp || !this.address || !port || this.away) return;
    const message = JSON.stringify({
      flash: VERSION, q: 'here', id: this.identity.id, port: this.port, ...(this.settings.discoverable && { name: this.settings.name }),
    });
    const known = this.settings.phones.filter((p) => p.address && !this.online.has(p.id)).map((p) => p.address);
    const router = await routerAddress();
    const send = (to, text = message) => new Promise((ok) => {
      if (!this.udp) return ok(null);
      this.udp.send(text, port, to, (e) => ok(e?.code ?? null));
    });
    for (const to of new Set([...known, ...(router ? [router] : []), ...(this.settings.discoverable ? broadcastAddresses() : [])])) send(to);
    // Only this address tells whether macOS lets Flash reach other devices, and makes it ask:
    // it always lets the router through, and says "sent" for the network's own shared address
    // even when it is not. A hidden computer sends nothing in it.
    const code = await send(EVERYONE, this.settings.discoverable ? message : '');
    const blocked = code === 'EHOSTUNREACH' || code === 'EPERM';
    if (blocked !== this.blocked) { this.blocked = blocked; this.emit('changed'); }
  }

  accept(socket) {
    if (this.away) return socket.destroy();
    const c = { socket, phone: null, paired: false, buffer: [], size: 0, file: null, offer: null };
    this.sockets.add(socket);
    socket.setNoDelay(true);
    socket.setTimeout(HELLO_TIMEOUT, () => socket.destroy());
    socket.on('error', () => {});
    socket.on('data', (d) => (c.file ? this.fileData(c, d) : this.lineData(c, d)));
    socket.on('close', () => {
      this.sockets.delete(socket);
      const t = c.file;
      if (t?.c === c && !t.done && !t.dead) {
        if (t.resume) this.hold(t);
        else this.discard(t, t.received ? undefined : 'The connection dropped');
      }
      const o = c.offer;
      if (o?.c === c) {
        if (o.resume && this.offers.has(o.xfer)) {
          o.c = null;
          o.stream?.destroy();
          o.timer = setTimeout(() => this.settle(o, 'The connection dropped.'), this.resumeTimeout);
        } else this.settle(o, 'The connection dropped.');
      }
      if (c.phone && this.online.get(c.phone.id) === c) {
        this.online.delete(c.phone.id);
        this.emit('carry', { phase: 'cancel', phone: c.phone.id });
        this.emit('changed');
      }
      if (this.pairing?.c === c) { this.pairing = null; this.emit('pair-closed'); }
    });
  }

  send(c, message) {
    if (c && !c.socket.destroyed) c.socket.write(JSON.stringify(message) + '\n');
  }

  /** A message for a phone that is connected now. */
  tell(id, message) { this.send(this.online.get(id), message); }

  lineData(c, data) {
    let rest = data;
    while (rest.length && !c.file && !c.socket.destroyed) {
      const nl = rest.indexOf(10);
      const piece = nl < 0 ? rest : rest.subarray(0, nl);
      c.size += piece.length;
      if (c.size > (c.paired ? LINE_LIMIT_PAIRED : LINE_LIMIT_NEW)) return c.socket.destroy();
      c.buffer.push(piece);
      if (nl < 0) return;
      const line = Buffer.concat(c.buffer).toString('utf8');
      c.buffer = []; c.size = 0;
      rest = rest.subarray(nl + 1);
      let m;
      try { m = JSON.parse(line); } catch { return c.socket.destroy(); }
      if (!m || typeof m !== 'object') return c.socket.destroy();
      this.message(c, m);
    }
    if (rest.length && c.file) this.fileData(c, rest);
  }

  message(c, m) {
    if (!c.phone) return m.t === 'hello' ? this.hello(c, m) : c.socket.destroy();
    c.heard = Date.now();
    if (m.t === 'ping' || m.t === 'quiet') {
      if (c.paired) c.socket.setTimeout(m.t === 'quiet' ? QUIET_TIMEOUT : IDLE_TIMEOUT);
      return this.send(c, { t: 'pong' });
    }
    if (m.t === 'pair') return this.pair(c);
    if (!c.paired) return c.socket.destroy();
    if (m.t === 'control') return this.control(c);
    if (m.t === 'file') return this.fileStart(c, m);
    if (m.t === 'carry') return this.carry(c, m);
    if (m.t === 'get') return this.serve(c, m);
    if (m.t === 'direct') return this.online.get(c.phone.id) === c ? this.emit('direct', c.phone, m) : undefined;
    if (m.t === 'got') {
      const o = c.offer ?? this.offers.get(text(m.xfer, 64)); // on a new connection when the old one broke at the very end
      if (o?.phone === c.phone.id) { this.settle(o); c.socket.end(); }
      return;
    }
    if (m.t === 'dropped') { // the card was let go while this computer could not hear it
      const t = this.transfers.get(text(m.xfer, 64));
      if (t?.phone.id === c.phone.id) this.letGo(t);
      return;
    }
    if (m.t === 'refused') {
      const o = c.offer ?? this.offers.get(text(m.xfer, 64));
      if (o?.phone === c.phone.id) this.settle(o, text(m.message, 200) || 'The phone could not save it.');
    }
  }

  hello(c, m) {
    const id = text(m.phone?.id, 64);
    if (m.v !== VERSION || !/^[\w-]{8,64}$/.test(id)) {
      this.send(c, { t: 'error', code: 'version', message: 'Update Flash on both devices.' });
      return c.socket.end();
    }
    c.phone = { id, name: text(m.phone.name, 60) || 'Phone', platform: text(m.phone.platform, 20) || 'android' };
    const known = this.settings.phones.find((p) => p.id === id);
    c.paired = !!(known && typeof m.token === 'string' && sameHash(hash(m.token), known.token));
    c.gets = Array.isArray(m.can) && m.can.includes('get');
    if (c.paired) {
      known.lastSeen = Date.now();
      known.name = c.phone.name;
      const from = c.socket.remoteAddress?.replace(/^::ffff:/, '');
      if (!from?.startsWith('192.168.49.')) known.address = from; // a direct link's address is gone after the file, see direct.js
      this.save();
    }
    c.socket.setTimeout(c.paired ? IDLE_TIMEOUT : 120_000);
    this.send(c, {
      t: 'hello', v: VERSION, id: this.identity.id, name: this.settings.name, paired: c.paired,
      can: ['resume', ...(c.paired && this.canDirect() ? ['direct'] : [])],
    });
  }

  keepAlive() {
    for (const c of this.online.values()) if (Date.now() - c.heard > QUIET_PING) { c.heard = Date.now(); this.send(c, { t: 'ping' }); }
  }

  /** Marks this connection as the live link behind the phone's green dot. */
  control(c) {
    const old = this.online.get(c.phone.id);
    this.online.set(c.phone.id, c);
    if (old && old !== c) old.socket.destroy();
    this.emit('changed');
    // A phone whose Flash was restarted no longer knows what it was fetching. One that does ignores this.
    const waiting = [...this.offers.values()].filter((o) => o.phone === c.phone.id && o.resume && !o.c);
    if (waiting.length) setTimeout(() => {
      for (const o of waiting) if (this.offers.has(o.xfer) && !o.c && this.online.get(c.phone.id) === c) this.offer(c, o);
    }, this.offerAgain).unref();
  }

  pair(c) {
    const deny = (reason) => this.send(c, { t: 'denied', reason });
    const from = c.socket.remoteAddress;
    if (this.pairing) return deny('busy');
    if (Date.now() - (this.denied.get(from) ?? 0) < DENY_COOLDOWN) return deny('wait');
    const request = { c };
    this.pairing = request;
    this.emit('pair-request', { ...c.phone, address: from?.replace(/^::ffff:/, '') }, (allowed) => {
      if (this.pairing !== request) return;
      this.pairing = null;
      if (!allowed) { this.denied.set(from, Date.now()); return deny('declined'); }
      const token = crypto.randomBytes(32).toString('base64url');
      const now = Date.now();
      this.settings.phones = this.settings.phones.filter((p) => p.id !== c.phone.id);
      this.settings.phones.unshift({
        ...c.phone, token: hash(token), pairedAt: now, lastSeen: now, address: from?.replace(/^::ffff:/, ''),
      });
      this.save();
      c.paired = true;
      c.socket.setTimeout(IDLE_TIMEOUT);
      this.send(c, { t: 'paired', token });
      this.emit('paired', c.phone);
      this.emit('changed');
    });
  }

  forget(id) {
    this.settings.phones = this.settings.phones.filter((p) => p.id !== id);
    this.save();
    const c = this.online.get(id);
    if (c) { this.send(c, { t: 'forgotten' }); c.socket.end(); }
    for (const t of this.transfers.values()) if (t.phone.id === id) this.abandon(t);
    for (const o of this.offers.values()) if (o.phone === id) this.settle(o, 'This phone was forgotten.');
    this.emit('changed');
  }

  // ---------- from this computer to a phone ----------

  /** Phones that are connected now and new enough to receive files. */
  receivers() {
    return [...this.online.values()].filter((c) => c.gets).map((c) => c.phone);
  }

  /**
   * Hands one file to a connected phone.
   * @param file {path, name, size, thumb?}
   * @returns {done, cancel} `done` resolves to the milliseconds it took once the phone has saved it.
   */
  deliver(phoneId, file, onProgress = () => {}) {
    const c = this.online.get(phoneId);
    const o = { ...file, xfer: crypto.randomUUID(), phone: phoneId, c: null, onProgress };
    const done = new Promise((ok, no) => { o.ok = ok; o.no = no; });
    done.catch(() => {});
    if (!c?.gets) { o.no(new Error('The phone is not connected.')); return { done, cancel: () => {} }; }
    this.offers.set(o.xfer, o);
    o.timer = setTimeout(() => {
      // The link looked alive but isn't. Drop it, so the phone's next one starts clean.
      o.lost = true;
      this.settle(o, 'The phone didn’t answer.');
      c.socket.destroy();
    }, this.offerTimeout);
    this.offer(c, o);
    return { done, cancel: () => this.settle(o, 'Cancelled') };
  }

  offer(c, o) { this.send(c, { t: 'offer', xfer: o.xfer, name: safeName(o.name), size: o.size, thumb: o.thumb ?? undefined }); }

  /** The phone came to fetch a file. It only gets what was offered to it, once, or the rest of it after a lost connection. */
  serve(c, m) {
    const o = this.offers.get(text(m.xfer, 64));
    const resume = Number.isSafeInteger(m.from) && m.from >= 0;
    if (!o || o.phone !== c.phone.id || c.offer || (o.c && !(resume && o.resume)) || (resume && m.from > o.size)) return c.socket.destroy();
    clearTimeout(o.timer);
    const old = o.c;
    o.stream?.destroy();
    o.c = c;
    o.resume = resume;
    old?.socket.destroy();
    c.offer = o;
    o.started ??= Date.now();
    c.socket.setTimeout(IDLE_TIMEOUT);
    this.send(c, { t: 'file', xfer: o.xfer, size: o.size });
    let read = resume ? m.from : 0;
    if (read === o.size) return;
    const stream = fs.createReadStream(o.path, { start: read, end: o.size - 1, highWaterMark: 1024 * 1024 });
    o.stream = stream;
    let told = 0;
    stream.on('data', (d) => {
      read += d.length;
      if (!c.socket.write(d)) stream.pause();
      const now = Date.now();
      if (now - told > pulse(o.size)) { told = now; o.onProgress(Math.max(0, read - c.socket.writableLength), o.size); }
    });
    c.socket.on('drain', () => stream.resume());
    stream.on('error', () => { if (o.stream === stream) this.settle(o, 'The file can’t be read any more.'); });
    stream.on('end', () => { if (read < o.size) this.settle(o, 'It changed while it was being sent.'); });
  }

  /** Ends an offer, well or badly. */
  settle(o, problem) {
    if (!this.offers.delete(o.xfer)) return;
    clearTimeout(o.timer);
    o.stream?.destroy();
    if (problem) {
      const control = this.online.get(o.phone);
      if (control) this.send(control, { t: 'withdraw', xfer: o.xfer });
      o.c?.socket.destroy();
      o.no(Object.assign(new Error(problem), { lost: !!o.lost }));
    } else {
      o.onProgress(o.size, o.size);
      o.c?.socket.end();
      o.ok(Date.now() - o.started);
    }
  }

  carry(c, m) {
    const phone = c.phone.id;
    const xfer = text(m.xfer, 64);
    const where = {
      edge: EDGES.has(m.edge) ? m.edge : 'right',
      out: num(m.out, 0, 1), near: num(m.near, 0, 1), along: num(m.along, 0, 1),
      at: Number.isFinite(m.at) ? m.at : null, // the phone's clock, so its movement can be played back evenly
    };
    if (m.phase === 'start') {
      const card = m.card ?? {};
      const thumb = typeof card.thumb === 'string' && /^[A-Za-z0-9+/=]+$/.test(card.thumb) ? card.thumb : null;
      this.emit('carry', {
        phase: 'start', phone, xfer, thumb,
        name: safeName(card.name), size: num(card.size, 0, Number.MAX_SAFE_INTEGER),
        video: card.video === true, aspect: num(card.aspect || 1, 0.4, 2.5),
      });
    } else if (m.phase === 'move') {
      this.emit('carry', { phase: 'move', phone, xfer, ...where });
    } else if (m.phase === 'drop') {
      this.emit('carry', { phase: 'drop', phone, xfer, ...where, speed: num(m.speed, 0, 12) });
      const t = this.transfers.get(xfer);
      if (!t) this.drops.set(xfer, Date.now());
      else if (t.phone.id === phone) this.letGo(t);
    } else if (m.phase === 'cancel') {
      this.emit('carry', { phase: 'cancel', phone, xfer });
      const t = this.transfers.get(xfer);
      if (t && t.phone.id === phone) this.abandon(t);
    }
  }

  async fileStart(c, m) {
    const size = Number(m.size);
    const xfer = text(m.xfer, 64);
    const resume = m.resume === true;
    const known = this.transfers.get(xfer);
    if (!Number.isSafeInteger(size) || size < 0 || !/^[\w-]{8,64}$/.test(xfer) || c.file
      || (known && !(resume && known.resume && known.phone.id === c.phone.id && known.size === size))) {
      return c.socket.destroy();
    }
    if (known) return this.fileAgain(c, known, m);
    if (this.stopped.has(xfer)) { this.send(c, { t: 'error', xfer, message: STOPPED }); return c.socket.end(); }
    const landed = resume ? this.saved.get(xfer) : null;
    if (landed?.phone === c.phone.id) {
      for (const say of [{ t: 'have', got: size }, { t: 'received' }, { t: 'saved', name: landed.name }]) this.send(c, { ...say, xfer });
      return c.socket.end();
    }
    const dir = this.settings.saveDir;
    const t = {
      c, xfer, size, dir, phone: c.phone, name: safeName(m.name), got: 0, started: Date.now(), told: 0,
      temp: path.join(dir, `.flash-${crypto.randomUUID()}.part`), received: false,
      dropped: null, resume,
    };
    if (this.drops.delete(xfer) || m.dropped === true) t.dropped = Date.now();
    c.file = t;
    this.transfers.set(xfer, t);
    c.socket.setTimeout(IDLE_TIMEOUT);
    t.out = fs.createWriteStream(t.temp, { flags: 'wx', mode: 0o644, highWaterMark: 8 * 1024 * 1024 });
    t.out.on('error', (e) => this.fail(t, e.code === 'ENOSPC'
      ? 'The computer is out of space.' : `The computer could not save to ${path.basename(dir)}.`));
    t.out.on('drain', () => t.c?.socket.resume());
    if (resume) this.send(c, { t: 'have', xfer, got: 0 });
    try {
      const { bavail, bsize } = await fs.promises.statfs(dir);
      if (bavail * bsize < size + 50 * 1024 * 1024) this.fail(t, 'The computer is out of space.');
    } catch {}
    if (size === 0) this.fileEnd(t);
  }

  /** The phone is back, perhaps over another Wi-Fi, with the rest of a file. */
  fileAgain(c, t, m) {
    clearTimeout(t.lost);
    const old = t.c;
    t.c = c;
    c.file = t;
    if (m.dropped === true) t.dropped ??= Date.now();
    old?.socket.destroy();
    c.socket.setTimeout(IDLE_TIMEOUT);
    this.send(c, { t: 'have', xfer: t.xfer, got: t.got });
    if (t.received) this.arrived(t);
    else if (t.out.writableNeedDrain) c.socket.pause();
  }

  /** The card has been let go, so the file may land. */
  letGo(t) { t.dropped ??= Date.now(); this.finish(t); }

  /** Files that have been let go and are not all here yet. */
  incoming() {
    return [...this.transfers.values()].filter((t) => t.dropped && !t.done).map((t) => (
      { xfer: t.xfer, name: t.name, size: t.size, got: t.got, from: t.phone.name, since: t.dropped, waiting: !t.c }));
  }

  /** Someone at this computer no longer wants a file. The phone hears it now, or when it comes back with the rest. */
  cancel(xfer) {
    const t = this.transfers.get(xfer);
    if (!t || t.done) return false;
    this.stopped.set(xfer, Date.now());
    this.fail(t, STOPPED);
    return true;
  }

  /** Keeps half a file for a while after its connection broke. */
  hold(t) {
    t.c = null;
    clearTimeout(t.lost);
    t.lost = setTimeout(() => this.discard(t, 'The connection dropped'), this.resumeTimeout);
  }

  /** The phone, or the person, no longer wants this one. */
  abandon(t) {
    const c = t.c;
    this.discard(t, t.received ? undefined : 'The connection dropped');
    c?.socket.destroy();
  }

  fileData(c, data) {
    const t = c.file;
    if (t.c !== c || t.dead || t.received || t.ending) return;
    const take = Math.min(data.length, t.size - t.got);
    t.got += take;
    if (take && !t.out.write(take === data.length ? data : data.subarray(0, take))) c.socket.pause();
    const now = Date.now();
    if (now - t.told > pulse(t.size)) { t.told = now; this.emit('progress', { xfer: t.xfer, got: t.got, size: t.size }); }
    if (t.got >= t.size) this.fileEnd(t);
  }

  fileEnd(t) {
    if (t.ending) return;
    t.ending = true;
    t.out.end((err) => {
      if (err || t.dead) return;
      t.received = true;
      t.ms = Date.now() - t.started;
      this.emit('progress', { xfer: t.xfer, got: t.size, size: t.size });
      this.arrived(t);
    });
  }

  /** Every byte is here. Says so, and lands the file if the card has been let go. */
  arrived(t) {
    t.c?.socket.resume();
    t.c?.socket.setTimeout(10 * 60_000); // the card may still be in the user's hand
    this.send(t.c, { t: 'received', xfer: t.xfer });
    this.finish(t);
  }

  async finish(t) {
    if (!t.received || !t.dropped || t.done || t.dead) return;
    t.done = true;
    try {
      const file = await moveInto(t.temp, t.dir, t.name);
      const now = new Date();
      await fs.promises.utimes(file, now, now).catch(() => {});
      clearTimeout(t.lost);
      this.transfers.delete(t.xfer);
      this.saved.set(t.xfer, { phone: t.phone.id, name: path.basename(file), at: Date.now() });
      this.send(t.c, { t: 'saved', xfer: t.xfer, name: path.basename(file) });
      t.c?.socket.end();
      this.emit('landed', {
        xfer: t.xfer, file, name: path.basename(file), size: t.size, ms: t.ms, at: Date.now(), from: t.phone.name,
      });
    } catch {
      t.done = false;
      this.fail(t, `The computer could not save to ${path.basename(t.dir)}.`);
    }
  }

  fail(t, message) {
    if (t.dead) return;
    const { c } = t;
    this.send(c, { t: 'error', xfer: t.xfer, message });
    this.discard(t, message);
    c?.socket.end();
    setTimeout(() => c?.socket.destroy(), 1500).unref(); // or an older Flash would send the rest of it for nothing
  }

  discard(t, message) {
    if (t.dead || t.done) return;
    t.dead = true;
    clearTimeout(t.lost);
    this.transfers.delete(t.xfer);
    t.out.destroy();
    fs.rm(t.temp, { force: true }, () => {});
    this.emit('failed', { xfer: t.xfer, name: t.name, message });
  }

  /** Half-finished files from a crash or a forced quit. */
  cleanParts() {
    try {
      for (const f of fs.readdirSync(this.settings.saveDir)) {
        if (PART.test(f)) fs.rmSync(path.join(this.settings.saveDir, f), { force: true });
      }
    } catch {}
  }
}

module.exports = { FlashServer, createIdentity, VERSION };
