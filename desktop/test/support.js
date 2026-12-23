// A pretend phone and a server in a temporary folder, shared by the tests.
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { once } = require('events');
const { FlashServer, createIdentity } = require('../src/server');

const PHONE = { id: 'phone-0001-test', name: 'Test Phone', platform: 'android' };

class FakePhone {
  static async open(server, { token, phone = PHONE, can } = {}) {
    const p = new FakePhone();
    p.lines = []; p.waiting = []; p.closed = false;
    p.socket = tls.connect({ port: server.port, host: '127.0.0.1', rejectUnauthorized: false });
    let buf = '';
    p.socket.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        const m = JSON.parse(buf.slice(0, i));
        const w = p.waiting.shift();
        if (w) w(m); else p.lines.push(m);
      }
    });
    p.socket.on('error', () => {});
    p.socket.on('close', () => { p.closed = true; p.waiting.forEach((w) => w({ t: 'closed' })); p.waiting = []; });
    await once(p.socket, 'secureConnect');
    p.send({ t: 'hello', v: 1, phone, token, can });
    p.greeting = await p.next();
    return p;
  }
  send(m) { this.socket.write(JSON.stringify(m) + '\n'); }
  next() {
    if (this.lines.length) return Promise.resolve(this.lines.shift());
    if (this.closed) return Promise.resolve({ t: 'closed' });
    return new Promise((r) => this.waiting.push(r));
  }
}

async function setup(t, { allow = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-test-'));
  const settings = { name: 'Test Mac', saveDir: dir, discoverable: true, phones: [] };
  const server = new FlashServer({ settings, identity: await createIdentity(), port: 0, discoveryPort: 0 });
  await server.start();
  server.on('pair-request', (_p, answer) => answer(allow));
  t.after(() => { server.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const pair = async (options) => {
    const p = await FakePhone.open(server, options);
    p.send({ t: 'pair' });
    const m = await p.next();
    p.send({ t: 'control' });
    return { control: p, token: m.token, reply: m };
  };
  return { dir, settings, server, pair };
}

const visible = (dir) => fs.readdirSync(dir).filter((f) => !f.startsWith('.'));
const until = async (check, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end;) { if (check()) return; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail('timed out waiting');
};
const xferId = () => crypto.randomUUID();

module.exports = { PHONE, FakePhone, setup, visible, until, xferId };
