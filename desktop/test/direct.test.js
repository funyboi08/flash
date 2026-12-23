// Files that survive a lost connection, and the direct link that depends on it.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Direct } = require('../src/direct');
const { PHONE, FakePhone, setup, visible, until, xferId } = require('./support');

const SIZE = 3_000_000;
const parts = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.part'));
const carry = (control, xfer, phase) => control.send({ t: 'carry', phase, xfer, edge: 'left', out: 1, along: 0.5, speed: 1, card: { name: 'big.mp4', size: SIZE } });

/** Opens a file connection the way a new phone does and returns how much the computer already has. */
async function begin(server, token, xfer, more = {}) {
  const f = await FakePhone.open(server, { token });
  f.send({ t: 'file', xfer, name: 'big.mp4', size: SIZE, resume: true, ...more });
  const have = await f.next();
  return { f, have };
}

async function half(t) {
  const all = await setup(t);
  const { control, token } = await all.pair();
  const data = crypto.randomBytes(SIZE);
  const xfer = xferId();
  carry(control, xfer, 'start');
  const { f, have } = await begin(all.server, token, xfer);
  assert.deepEqual(have, { t: 'have', xfer, got: 0 });
  f.socket.write(data.subarray(0, SIZE / 2));
  await until(() => all.server.transfers.get(xfer)?.got === SIZE / 2);
  return { ...all, control, token, data, xfer, f };
}

test('a file from the phone carries on where a lost connection left it', async (t) => {
  const { server, dir, control, token, data, xfer, f } = await half(t);
  f.socket.destroy();
  await until(() => server.transfers.get(xfer).c === null);
  carry(control, xfer, 'drop');
  const again = await begin(server, token, xfer);
  assert.equal(again.have.got, SIZE / 2);
  again.f.socket.write(data.subarray(again.have.got));
  assert.equal((await again.f.next()).t, 'received');
  assert.equal((await again.f.next()).t, 'saved');
  assert.deepEqual(visible(dir), ['big.mp4']);
  assert.ok(fs.readFileSync(path.join(dir, 'big.mp4')).equals(data));
  assert.deepEqual(parts(dir), []);
});

test('the phone may be back before the computer noticed it was gone', async (t) => {
  const { server, dir, control, token, data, xfer, f } = await half(t);
  const again = await begin(server, token, xfer, { dropped: true }); // and the drop itself got lost
  assert.equal(again.have.got, SIZE / 2);
  await until(() => f.closed);
  again.f.socket.write(data.subarray(SIZE / 2));
  await until(() => visible(dir).length === 1);
  assert.ok(fs.readFileSync(path.join(dir, 'big.mp4')).equals(data));
  control.socket.destroy();
});

test('a drop the computer could not hear is told again', async (t) => {
  const { server, dir, token, data, xfer, f } = await half(t);
  f.socket.write(data.subarray(SIZE / 2));
  assert.equal((await f.next()).t, 'received');
  assert.deepEqual(visible(dir), []);
  const control = await FakePhone.open(server, { token });
  control.send({ t: 'control' });
  control.send({ t: 'dropped', xfer });
  assert.equal((await f.next()).t, 'saved');
  assert.deepEqual(visible(dir), ['big.mp4']);
});

test('a phone that missed the end hears it again, and the file lands once', async (t) => {
  const { server, dir, control, token, data, xfer, f } = await half(t);
  carry(control, xfer, 'drop');
  f.socket.write(data.subarray(SIZE / 2));
  await until(() => visible(dir).length === 1);
  const again = await begin(server, token, xfer, { dropped: true });
  assert.equal(again.have.got, SIZE);
  assert.equal((await again.f.next()).t, 'received');
  assert.equal((await again.f.next()).t, 'saved');
  assert.deepEqual(visible(dir), ['big.mp4']);
});

test('half a file is thrown away when the phone stays away, pulls it back or is forgotten', async (t) => {
  for (const how of ['away', 'cancel', 'forget']) {
    const { server, dir, control, xfer, f } = await half(t);
    server.resumeTimeout = how === 'away' ? 60 : 60_000;
    f.socket.destroy();
    if (how !== 'away') await until(() => server.transfers.get(xfer)?.c === null);
    if (how === 'cancel') carry(control, xfer, 'cancel');
    if (how === 'forget') server.forget(PHONE.id);
    await until(() => server.transfers.size === 0 && parts(dir).length === 0);
    assert.deepEqual(visible(dir), []);
  }
});

test('nobody else can continue a file, and it can’t change size', async (t) => {
  const { server, token, xfer } = await half(t);
  const other = { id: 'phone-0002-other', name: 'Other', platform: 'android' };
  const o = await FakePhone.open(server, { phone: other });
  o.send({ t: 'pair' });
  const theirs = (await o.next()).token;
  const thief = await FakePhone.open(server, { phone: other, token: theirs });
  thief.send({ t: 'file', xfer, name: 'big.mp4', size: SIZE, resume: true });
  assert.equal((await thief.next()).t, 'closed');
  const wrong = await FakePhone.open(server, { token });
  wrong.send({ t: 'file', xfer, name: 'big.mp4', size: SIZE + 1, resume: true });
  assert.equal((await wrong.next()).t, 'closed');
  assert.equal(server.transfers.get(xfer).got, SIZE / 2);
});

test('a file to the phone carries on too', async (t) => {
  const { dir, server, pair } = await setup(t);
  const { control, token } = await pair({ can: ['get'] });
  await until(() => server.receivers().length === 1);
  const data = crypto.randomBytes(SIZE);
  const file = path.join(dir, 'movie.mp4');
  fs.writeFileSync(file, data);
  const trip = server.deliver(PHONE.id, { path: file, name: 'movie.mp4', size: SIZE });
  const { xfer } = await control.next();
  const get = async (from, enough) => {
    const f = await FakePhone.open(server, { token, can: ['get'] });
    f.socket.removeAllListeners('data');
    const seen = [];
    let n = 0;
    let head = null;
    f.socket.on('data', (d) => {
      if (head === null) {
        const i = d.indexOf(10);
        head = JSON.parse(d.subarray(0, i));
        d = d.subarray(i + 1);
      }
      seen.push(d); n += d.length;
    });
    f.send({ t: 'get', xfer, from });
    await until(() => n >= enough);
    return { f, head, bytes: () => Buffer.concat(seen) };
  };
  const first = await get(0, 1000);
  assert.equal(first.head.size, SIZE);
  first.f.socket.destroy();
  const got = first.bytes();
  await until(() => server.offers.get(xfer).c === null);
  const second = await get(got.length, SIZE - got.length);
  assert.ok(Buffer.concat([got, second.bytes()]).equals(data));
  // The last word can get lost as well.
  second.f.socket.destroy();
  const last = await FakePhone.open(server, { token, can: ['get'] });
  last.send({ t: 'got', xfer });
  await trip.done;
  assert.equal(server.offers.size, 0);
});

test('a phone whose Flash was restarted is offered the file again', async (t) => {
  const { dir, server, pair } = await setup(t);
  server.offerAgain = 50;
  const { control, token } = await pair({ can: ['get'] });
  await until(() => server.receivers().length === 1);
  const file = path.join(dir, 'movie.mp4');
  fs.writeFileSync(file, crypto.randomBytes(SIZE));
  const trip = server.deliver(PHONE.id, { path: file, name: 'movie.mp4', size: SIZE });
  const { xfer } = await control.next();
  const f = await FakePhone.open(server, { token, can: ['get'] });
  f.socket.removeAllListeners('data');
  f.send({ t: 'get', xfer, from: 0 });
  await until(() => server.offers.get(xfer).c !== null);
  f.socket.destroy();
  control.socket.destroy();
  await until(() => server.offers.get(xfer).c === null && server.online.size === 0);
  const fresh = await FakePhone.open(server, { token, can: ['get'] });
  fresh.send({ t: 'control' });
  const again = await fresh.next();
  assert.deepEqual([again.t, again.xfer, again.size], ['offer', xfer, SIZE]);
  trip.cancel();
});

test('a computer whose Flash was restarted takes the file from the start and saves it', async (t) => {
  const { server, dir, pair } = await setup(t);
  const { token } = await pair();
  const data = crypto.randomBytes(SIZE);
  const { f, have } = await begin(server, token, xferId(), { dropped: true });
  assert.equal(have.got, 0);
  f.socket.write(data);
  assert.equal((await f.next()).t, 'received');
  assert.equal((await f.next()).t, 'saved');
  assert.ok(fs.readFileSync(path.join(dir, 'big.mp4')).equals(data));
});

// ---------- the direct link ----------

const LINK = { t: 'direct', ssid: 'DIRECT-a1-Flash-b2c3', pass: 'abcdefghijklmnop1234', ip: '192.168.49.1' };

async function linked(t, { allow = async () => true, how = '', patience } = {}) {
  const all = await setup(t);
  all.server.canDirect = () => true;
  let joins = 0;
  const direct = new Direct({
    server: all.server, allow, patience,
    join: () => { joins++; return spawn(process.execPath, [path.join(__dirname, 'fake-join.js')], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, FAKE_JOIN: how } }); },
  });
  t.after(() => direct.stop());
  const { control, token } = await all.pair();
  const ask = async (m) => { control.send(m); return control.next(); };
  return { ...all, direct, control, token, ask, joins: () => joins };
}

test('it joins the phone’s own Wi-Fi after a yes, and comes back when told', async (t) => {
  let asked = null;
  const { server, direct, control, token, ask } = await linked(t, { allow: async (_p, about) => { asked = about; return true; } });
  const hello = await FakePhone.open(server, { token });
  assert.deepEqual(hello.greeting.can, ['resume', 'direct']);
  assert.deepEqual(await ask({ t: 'direct', want: true, name: 'big.mp4', seconds: 354 }), { t: 'direct', go: 'ready' });
  assert.deepEqual(asked, { name: 'big.mp4', seconds: 354 });
  let changes = 0;
  direct.on('changed', () => changes++);
  assert.deepEqual(await ask(LINK), { t: 'direct', go: 'leaving' });
  control.socket.destroy();
  await until(() => direct.linked);
  const back = await FakePhone.open(server, { token });
  back.send({ t: 'control' });
  back.send({ t: 'direct', go: 'done' });
  await until(() => !direct.trip);
  assert.equal(direct.linked, false);
  assert.equal(changes, 2);
});

test('it stays where it is without a yes, a question first, or a proper name', async (t) => {
  const no = { t: 'direct', go: 'no' };
  const refused = await linked(t, { allow: async () => false });
  assert.deepEqual(await refused.ask({ t: 'direct', want: true }), no);
  assert.deepEqual(await refused.ask(LINK), no);
  const { ask, joins } = await linked(t);
  assert.deepEqual(await ask(LINK), no);
  for (const bad of [{ ssid: 'Cafe' }, { ssid: 'DIRECT-a1\nx' }, { pass: 'short' }, { ip: 'x' }, { ip: undefined }]) {
    assert.equal((await ask({ t: 'direct', want: true })).go, 'ready');
    assert.deepEqual(await ask({ ...LINK, ...bad }), no);
  }
  assert.equal(joins() + refused.joins(), 0);
});

test('when the link can’t be found or joined the phone hears it and files can go on', async (t) => {
  const missing = await linked(t, { how: 'missing' });
  await missing.ask({ t: 'direct', want: true });
  assert.deepEqual(await missing.ask(LINK), { t: 'direct', go: 'no' });
  await until(() => !missing.direct.trip);
  assert.ok(missing.server.online.has(PHONE.id));

  const failed = await linked(t, { how: 'failed' });
  await failed.ask({ t: 'direct', want: true });
  assert.equal((await failed.ask(LINK)).go, 'leaving');
  await until(() => !failed.direct.trip);
  assert.equal(failed.direct.linked, false);
});

test('it comes back by itself when the phone never shows up on the link', async (t) => {
  const { direct, control, ask } = await linked(t, { patience: 300 });
  await ask({ t: 'direct', want: true });
  await ask(LINK);
  control.socket.destroy();
  await until(() => direct.linked);
  await until(() => !direct.trip, 4000);
});
