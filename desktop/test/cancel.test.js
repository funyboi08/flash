// Stopping a file half way, from either side.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Direct } = require('../src/direct');
const { Inbox } = require('../src/inbox');
const { Outbox } = require('../src/outbox');
const { FakePhone, setup, visible, until, xferId } = require('./support');

const SIZE = 3_000_000;
const hidden = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.part'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** A file let go on the phone, half of it here. */
async function half(t, { resume = true } = {}) {
  const all = await setup(t);
  const { control, token } = await all.pair({ can: ['get'] });
  const xfer = xferId();
  const failed = [];
  all.server.on('failed', (f) => failed.push(f));
  const inbox = new Inbox({ server: all.server, after: 100, every: 40 });
  t.after(() => inbox.stop());
  const seen = [];
  inbox.on('changed', (files) => seen.push(files));
  control.send({ t: 'carry', phase: 'start', xfer, card: { name: 'big.mp4', size: SIZE, thumb: 'QUJD' } });
  const f = await FakePhone.open(all.server, { token });
  f.send({ t: 'file', xfer, name: 'big.mp4', size: SIZE, ...(resume && { resume }) });
  if (resume) assert.equal((await f.next()).t, 'have');
  f.socket.write(Buffer.alloc(SIZE / 2));
  await until(() => all.server.transfers.get(xfer)?.got === SIZE / 2);
  const drop = () => control.send({ t: 'carry', phase: 'drop', xfer, edge: 'left', out: 1, along: 0.5, speed: 1 });
  return { ...all, control, token, xfer, f, failed, inbox, seen, drop };
}

for (const resume of [true, false]) {
  test(`Cancel on the computer stops a file from ${resume ? 'a phone' : 'an older phone'} and tells it`, async (t) => {
    const { server, dir, control, xfer, f, failed, inbox, drop } = await half(t, { resume });
    drop();
    await until(() => server.incoming().length === 1);
    inbox.cancel(xfer);
    assert.deepEqual(await f.next(), { t: 'error', xfer, message: 'It was cancelled on the computer.' });
    f.socket.write(Buffer.alloc(200_000)); // still on its way when the phone hears it
    await until(() => f.closed);
    assert.equal(server.transfers.size, 0);
    assert.equal(failed.length, 1);
    await until(() => hidden(dir).length === 0);
    assert.deepEqual(visible(dir), []);
    assert.equal(control.closed, false); // the phone itself stays connected
    assert.equal(server.cancel(xfer), false);
  });
}

test('a file cancelled while its phone is away is refused when the phone comes back with the rest', async (t) => {
  const { server, dir, token, xfer, f, drop } = await half(t);
  drop();
  f.socket.destroy();
  await until(() => server.incoming()[0]?.waiting);
  assert.equal(server.cancel(xfer), true);
  const again = await FakePhone.open(server, { token });
  again.send({ t: 'file', xfer, name: 'big.mp4', size: SIZE, resume: true, dropped: true });
  assert.equal((await again.next()).t, 'error');
  await until(() => again.closed);
  assert.equal(server.transfers.size, 0);
  assert.deepEqual([...visible(dir), ...hidden(dir)], []);
});

test('the panel lists a file once it was let go and takes a while, and empties when it is over', async (t) => {
  const { server, xfer, f, inbox, seen, drop } = await half(t);
  await wait(200);
  assert.deepEqual(seen, []); // still in the hand
  drop();
  await until(() => seen.length > 0);
  assert.deepEqual({ ...seen[0][0], left: null }, { xfer, name: 'big.mp4', size: SIZE, got: SIZE / 2, from: 'Test Phone', waiting: false, left: null, thumb: 'QUJD' });
  for (let i = 0; i < 6; i++) { f.socket.write(Buffer.alloc(100_000)); await wait(45); }
  const { left } = inbox.state()[0];
  assert.ok(left > 0.1 && left < 5, `left ${left}`);
  f.socket.write(Buffer.alloc(SIZE / 2 - 600_000));
  await until(() => seen.at(-1).length === 0);
  await until(() => inbox.timer === null); // nothing runs while nothing travels
  assert.equal(server.transfers.size, 0);
});

test('a quick file never shows the panel', async (t) => {
  const { f, seen, server, drop } = await half(t);
  f.socket.write(Buffer.alloc(SIZE / 2));
  drop();
  await until(() => server.transfers.size === 0);
  await wait(200);
  assert.deepEqual(seen, []);
});

test('Cancel on the phone stops a file from the computer, and the next one still goes', async (t) => {
  const { server, dir, pair } = await setup(t);
  const { control } = await pair({ can: ['get'] });
  await until(() => server.receivers().length === 1);
  const outbox = new Outbox({ server });
  const file = (name) => { const p = path.join(dir, name); fs.writeFileSync(p, 'x'.repeat(5000)); return p; };
  outbox.add([file('one.txt'), file('two.txt')]);
  const one = await control.next();
  control.send({ t: 'refused', xfer: one.xfer, message: 'It was cancelled on the phone.' });
  assert.equal((await control.next()).t, 'withdraw');
  const two = await control.next();
  assert.equal(two.name, 'two.txt');
  control.send({ t: 'got', xfer: two.xfer });
  await until(() => outbox.state().stage === 'failed');
  assert.equal(outbox.state().message, 'It was cancelled on the phone.');
  assert.equal(outbox.sent.length, 1);
});

test('while it changes Wi-Fi nobody finds this computer, and afterwards they do', async (t) => {
  const { server, pair } = await setup(t);
  const { control, token } = await pair();
  const said = [];
  const direct = new Direct({
    server, allow: async () => true,
    join: () => spawn(process.execPath, [path.join(__dirname, 'fake-join.js')], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, FAKE_JOIN: 'failed' } }),
  });
  direct.on('said', (line) => said.push(line));
  t.after(() => direct.stop());
  control.send({ t: 'direct', want: true, name: 'big.mp4', seconds: 300 });
  await control.next();
  control.send({ t: 'direct', ssid: 'DIRECT-a1-Flash-x9Kq', pass: crypto.randomBytes(10).toString('hex'), ip: '192.168.49.1' });
  assert.equal((await control.next()).go, 'leaving');
  control.socket.destroy();
  await until(() => server.away);
  assert.deepEqual((await FakePhone.open(server, { token })).greeting, { t: 'closed' });
  await until(() => !server.away);
  assert.equal((await FakePhone.open(server, { token })).greeting.paired, true);
  await until(() => !direct.trip);
  assert.deepEqual(said, ['found', 'failed', 'home']);
});
