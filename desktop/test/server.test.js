const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { once } = require('events');
const { PHONE, FakePhone, setup, visible, until, xferId } = require('./support');
const { codeFor, hostPartFromCode, safeName, localAddress } = require('../src/net');

test('a phone pairs, reconnects with its token, and an unknown token is not trusted', async (t) => {
  const { server, settings, pair } = await setup(t);
  const { token } = await pair();
  assert.ok(token.length > 30);
  assert.equal(JSON.stringify(settings.phones).includes(token), false, 'only a hash of the token is stored');
  assert.equal((await FakePhone.open(server, { token })).greeting.paired, true);
  assert.equal((await FakePhone.open(server, { token: 'x'.repeat(43) })).greeting.paired, false);
});

test('clicking Don’t allow leaves the phone unpaired and makes it wait', async (t) => {
  const { server, settings } = await setup(t, { allow: false });
  const p = await FakePhone.open(server);
  p.send({ t: 'pair' });
  assert.deepEqual(await p.next(), { t: 'denied', reason: 'declined' });
  p.send({ t: 'pair' });
  assert.deepEqual(await p.next(), { t: 'denied', reason: 'wait' });
  assert.equal(settings.phones.length, 0);
});

test('an unpaired phone cannot send a file', async (t) => {
  const { server, dir } = await setup(t);
  const p = await FakePhone.open(server);
  p.send({ t: 'file', xfer: xferId(), name: 'a.txt', size: 3 });
  p.socket.write('abc');
  assert.equal((await p.next()).t, 'closed');
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('a file appears only after the drop, byte for byte', async (t) => {
  const { server, dir, pair } = await setup(t);
  const { control, token } = await pair();
  const data = crypto.randomBytes(5_000_003);
  const xfer = xferId();
  const landed = once(server, 'landed');
  const f = await FakePhone.open(server, { token });
  f.send({ t: 'file', xfer, name: 'photo.jpg', size: data.length });
  f.socket.write(data);
  assert.equal((await f.next()).t, 'received');
  assert.deepEqual(visible(dir), [], 'still in the hand: nothing visible yet');
  control.send({ t: 'carry', phase: 'drop', xfer, edge: 'left', along: 0.5, speed: 1 });
  assert.deepEqual(await f.next(), { t: 'saved', xfer, name: 'photo.jpg' });
  await landed;
  assert.ok(fs.readFileSync(path.join(dir, 'photo.jpg')).equals(data));
  assert.equal(fs.readdirSync(dir).length, 1, 'no temporary file left');
});

test('a drop that arrives before the file still lands it', async (t) => {
  const { server, dir, pair } = await setup(t);
  const { control, token } = await pair();
  const xfer = xferId();
  control.send({ t: 'carry', phase: 'drop', xfer, edge: 'right' });
  control.send({ t: 'ping' });
  assert.equal((await control.next()).t, 'pong');
  const f = await FakePhone.open(server, { token });
  f.send({ t: 'file', xfer, name: 'empty.txt', size: 0 });
  await until(() => visible(dir).length === 1);
  assert.equal(fs.statSync(path.join(dir, 'empty.txt')).size, 0);
});

test('pulling the card back deletes what was sent', async (t) => {
  const { server, dir, pair } = await setup(t);
  const { control, token } = await pair();
  const xfer = xferId();
  const f = await FakePhone.open(server, { token });
  f.send({ t: 'file', xfer, name: 'big.bin', size: 50_000_000 });
  f.socket.write(crypto.randomBytes(1_000_000));
  await until(() => fs.readdirSync(dir).length === 1);
  control.send({ t: 'carry', phase: 'cancel', xfer });
  await until(() => fs.readdirSync(dir).length === 0);
  assert.equal((await f.next()).t, 'closed');
});

test('losing the connection half way leaves nothing behind', async (t) => {
  const { server, dir, pair } = await setup(t);
  const { control, token } = await pair();
  const xfer = xferId();
  const failed = once(server, 'failed');
  const f = await FakePhone.open(server, { token });
  f.send({ t: 'file', xfer, name: 'half.bin', size: 9_000_000 });
  control.send({ t: 'carry', phase: 'drop', xfer, edge: 'left' });
  f.socket.write(crypto.randomBytes(500_000));
  await until(() => fs.readdirSync(dir).length === 1);
  f.socket.destroy();
  await failed;
  await until(() => fs.readdirSync(dir).length === 0);
});

test('an existing file is never replaced', async (t) => {
  const { server, dir, pair } = await setup(t);
  const { control, token } = await pair();
  fs.writeFileSync(path.join(dir, 'note.txt'), 'mine');
  for (const body of ['one', 'two']) {
    const xfer = xferId();
    const f = await FakePhone.open(server, { token });
    f.send({ t: 'file', xfer, name: '../../note.txt', size: 3 });
    f.socket.write(body);
    control.send({ t: 'carry', phase: 'drop', xfer, edge: 'left' });
    while ((await f.next()).t !== 'saved');
  }
  assert.deepEqual(visible(dir).sort(), ['note 2.txt', 'note 3.txt', 'note.txt']);
  assert.equal(fs.readFileSync(path.join(dir, 'note.txt'), 'utf8'), 'mine');
});

test('forgetting a phone cuts it off', async (t) => {
  const { server, pair } = await setup(t);
  const { control, token } = await pair();
  await until(() => server.online.size === 1);
  server.forget(PHONE.id);
  assert.equal((await control.next()).t, 'forgotten');
  assert.equal((await FakePhone.open(server, { token })).greeting.paired, false);
});

test('garbage and oversized lines close the connection', async (t) => {
  const { server } = await setup(t);
  for (const junk of ['not json\n', 'null\n', 'x'.repeat(20_000), '{"t":"file"}\n']) {
    const s = tls.connect({ port: server.port, host: '127.0.0.1', rejectUnauthorized: false });
    s.on('error', () => {}); s.resume();
    await once(s, 'secureConnect');
    s.write(junk);
    await once(s, 'close');
  }
});

test('discovery answers phones, and goes quiet when switched off', async (t) => {
  const { server, settings } = await setup(t);
  const ask = async (extra = {}) => {
    const s = dgram.createSocket('udp4');
    try {
      s.send(JSON.stringify({ flash: 1, q: 'find', ...extra }), server.udp.address().port, '127.0.0.1');
      return await Promise.race([once(s, 'message').then(([m]) => JSON.parse(m)), new Promise((r) => setTimeout(r, 250, null))]);
    } finally { s.close(); }
  };
  await until(() => { try { return server.udp.address().port; } catch { return false; } });
  assert.deepEqual(await ask(), { flash: 1, id: server.identity.id, name: 'Test Mac', port: server.port });
  settings.discoverable = false;
  assert.equal(await ask(), null);
  assert.equal((await ask({ want: server.identity.id })).name, 'Test Mac', 'phones that already know it still find it');
});

test('six-digit codes round-trip and catch typos', () => {
  for (const ip of ['10.2.100.28', '192.168.1.7', '172.16.255.255', '10.0.0.1']) {
    const code = codeFor(ip);
    assert.match(code, /^\d{6}$/);
    assert.deepEqual(hostPartFromCode(code), ip.split('.').slice(2).map(Number));
    for (let i = 0; i < 5; i++) {
      const typo = code.slice(0, i) + ((Number(code[i]) + 1) % 10) + code.slice(i + 1);
      assert.equal(hostPartFromCode(typo), null);
    }
  }
  assert.equal(codeFor('10.2.100.28'), '256282'); // the Android tests check the same value
});

test('file names cannot leave the folder or hide', () => {
  assert.equal(safeName('../../etc/passwd'), 'passwd');
  assert.equal(safeName('..\\..\\a.txt'), 'a.txt');
  assert.equal(safeName('.bashrc'), 'bashrc');
  assert.equal(safeName('a\u202egpj.exe'), 'agpj.exe');
  assert.equal(safeName('..'), 'File');
  assert.equal(safeName(''), 'File');
  assert.equal(safeName('फ़ोटो 1.jpg').endsWith('.jpg'), true);
  assert.ok(Buffer.byteLength(safeName('é'.repeat(400) + '.jpeg')) <= 200);
});

test('Wi-Fi is chosen over VPN and loopback', () => {
  const v4 = (address, internal = false) => [{ address, internal, family: 'IPv4' }];
  assert.equal(localAddress({ lo0: v4('127.0.0.1', true), utun3: v4('10.8.0.2'), en0: v4('10.2.100.28') }), '10.2.100.28');
  assert.equal(localAddress({ lo0: v4('127.0.0.1', true) }), null);
});

test('speed over loopback', async (t) => {
  const { server, dir, pair } = await setup(t);
  const { control, token } = await pair();
  const chunk = crypto.randomBytes(1024 * 1024);
  const n = 300;
  const xfer = xferId();
  const f = await FakePhone.open(server, { token });
  control.send({ t: 'carry', phase: 'drop', xfer, edge: 'left' });
  const start = Date.now();
  f.send({ t: 'file', xfer, name: 'speed.bin', size: n * chunk.length });
  for (let i = 0; i < n; i++) if (!f.socket.write(chunk)) await once(f.socket, 'drain');
  while ((await f.next()).t !== 'saved');
  const s = (Date.now() - start) / 1000;
  t.diagnostic(`${n} MB in ${s.toFixed(2)} s = ${(n / s).toFixed(0)} MB/s`);
  assert.equal(fs.statSync(path.join(dir, 'speed.bin')).size, n * chunk.length);
});
