const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { execFileSync } = require('child_process');
const { FakePhone, setup, until } = require('./support');
const { Outbox } = require('../src/outbox');
const { beaconId, broadcastAddresses } = require('../src/net');

const can = ['get'];
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');

/** Fetches an offered file the way the phone does. */
function fetch(server, token, xfer, { phone, answer = { t: 'got' }, stopAt = Infinity } = {}) {
  return new Promise((ok, no) => {
    const s = tls.connect({ port: server.port, host: '127.0.0.1', rejectUnauthorized: false });
    const say = (m) => s.write(JSON.stringify(m) + '\n');
    const parts = [];
    let head = Buffer.alloc(0);
    let file = null;
    let got = 0;
    s.on('secureConnect', () => { say({ t: 'hello', v: 1, phone: phone ?? { id: 'phone-0001-test', name: 'Test Phone', platform: 'android' }, token }); say({ t: 'get', xfer }); });
    s.on('data', (d) => {
      while (!file && d.length) {
        head = Buffer.concat([head, d]);
        const nl = head.indexOf(10);
        if (nl < 0) return;
        const m = JSON.parse(head.subarray(0, nl));
        d = head.subarray(nl + 1);
        head = Buffer.alloc(0);
        if (m.t === 'file') file = m;
      }
      if (!file) return;
      parts.push(d);
      got += d.length;
      if (got >= stopAt) return s.destroy();
      if (got >= file.size) { say({ ...answer, xfer }); ok({ data: Buffer.concat(parts), size: file.size }); }
    });
    s.on('error', () => {});
    s.on('close', () => no(new Error('closed')));
  });
}

async function ready(t) {
  const all = await setup(t);
  const { control, token } = await all.pair({ can });
  await until(() => all.server.receivers().length === 1);
  const from = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-from-'));
  t.after(() => fs.rmSync(from, { recursive: true, force: true }));
  const make = (name, size) => { const f = path.join(from, name); const d = crypto.randomBytes(size); fs.writeFileSync(f, d); return { path: f, name, size, data: d }; };
  return { ...all, control, token, from, make };
}

test('a file reaches the phone byte for byte', async (t) => {
  const { server, control, token, make } = await ready(t);
  const file = make('Holiday.mov', 7_345_678);
  const seen = [];
  const { done } = server.deliver('phone-0001-test', file, (got) => seen.push(got));
  const offer = await control.next();
  assert.equal(offer.t, 'offer');
  assert.equal(offer.name, 'Holiday.mov');
  assert.equal(offer.size, file.size);
  const { data } = await fetch(server, token, offer.xfer);
  assert.equal(md5(data), md5(file.data));
  assert.ok(await done >= 0);
  assert.equal(seen.at(-1), file.size);
  assert.equal(server.offers.size, 0);
});

test('an empty file arrives too', async (t) => {
  const { server, control, token, make } = await ready(t);
  const { done } = server.deliver('phone-0001-test', make('empty.txt', 0));
  assert.equal((await fetch(server, token, (await control.next()).xfer)).data.length, 0);
  await done;
});

test('a file is only given to the phone it was offered to, and only once', async (t) => {
  const { server, control, token, make } = await ready(t);
  const file = make('Secret.pdf', 5000);
  server.deliver('phone-0001-test', file);
  const { xfer } = await control.next();
  const other = { id: 'phone-0002-other', name: 'Other', platform: 'android' };
  await assert.rejects(fetch(server, 'x'.repeat(43), xfer, { phone: other }), 'an unknown phone gets nothing');
  const second = await FakePhone.open(server, { phone: other });
  second.send({ t: 'pair' });
  const { token: otherToken } = await second.next();
  await assert.rejects(fetch(server, otherToken, xfer, { phone: other }), 'another paired phone gets nothing');
  await assert.rejects(fetch(server, token, crypto.randomUUID()), 'a made-up name gets nothing');
  await fetch(server, token, xfer);
  await assert.rejects(fetch(server, token, xfer), 'it can’t be fetched again');
});

test('a phone that disappears half way is reported', async (t) => {
  const { server, control, token, make } = await ready(t);
  const { done } = server.deliver('phone-0001-test', make('Big.bin', 30_000_000));
  const { xfer } = await control.next();
  fetch(server, token, xfer, { stopAt: 3_000_000 }).catch(() => {});
  await assert.rejects(done, /dropped/);
  assert.equal(server.offers.size, 0);
});

test('what the phone says went wrong reaches the user', async (t) => {
  const { server, control, token, make } = await ready(t);
  const { done } = server.deliver('phone-0001-test', make('a.bin', 1000));
  fetch(server, token, (await control.next()).xfer, { answer: { t: 'refused', message: 'The phone is full.' } }).catch(() => {});
  await assert.rejects(done, /The phone is full/);
});

test('an old Flash on the phone is not sent files it can’t receive', async (t) => {
  const { server, pair } = await setup(t);
  await pair();
  await until(() => server.online.size === 1);
  assert.deepEqual(server.receivers(), []);
  await assert.rejects(server.deliver('phone-0001-test', { path: '/etc/hosts', name: 'hosts', size: 1 }).done);
});

test('several files go one after another, folders as a zip', { skip: process.platform !== 'darwin' }, async (t) => {
  const { server, control, token, make, from } = await ready(t);
  const outbox = new Outbox({ server });
  const one = make('one.bin', 200_000);
  const folder = path.join(from, 'Trip to Goa');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'note.txt'), 'hello');
  const sent = [];
  outbox.on('sent', (s) => sent.push(s));
  await outbox.add([one.path, folder, path.join(from, 'missing.txt')]);
  const first = await control.next();
  assert.equal(first.name, 'one.bin');
  assert.equal(md5((await fetch(server, token, first.xfer)).data), md5(one.data));
  const second = await control.next();
  assert.equal(second.name, 'Trip to Goa.zip');
  const { data } = await fetch(server, token, second.xfer);
  const zip = path.join(from, 'back.zip');
  fs.writeFileSync(zip, data);
  assert.equal(execFileSync('/usr/bin/unzip', ['-p', zip, 'Trip to Goa/note.txt'], { encoding: 'utf8' }), 'hello');
  await until(() => !outbox.busy);
  assert.deepEqual(sent.map((s) => s.name), ['one.bin', 'Trip to Goa.zip']);
  assert.equal(outbox.state().stage, 'failed', 'the file that was not there is mentioned');
  assert.equal(outbox.state().lost, 1);
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('flash-zip-')), [], 'the zip is cleaned up');
});

test('files wait for the phone, and Cancel stops them', async (t) => {
  const { server, pair } = await setup(t);
  const outbox = new Outbox({ server });
  const file = path.join(os.tmpdir(), `flash-wait-${process.pid}`);
  fs.writeFileSync(file, crypto.randomBytes(20_000_000));
  t.after(() => fs.rmSync(file, { force: true }));
  await outbox.add([file]);
  assert.equal(outbox.state().stage, 'waiting');
  const { control } = await pair({ can });
  const offer = await control.next();
  assert.equal(offer.t, 'offer', 'it goes out as soon as the phone is there');
  assert.equal(outbox.state().stage, 'sending');
  outbox.cancel();
  assert.deepEqual(await control.next(), { t: 'withdraw', xfer: offer.xfer });
  assert.equal(outbox.state().stage, 'empty');
  assert.equal(server.offers.size, 0);
});

test('a phone that has gone quiet does not lose the file', async (t) => {
  const { server, control, make, pair } = await ready(t);
  server.offerTimeout = 150;
  const outbox = new Outbox({ server });
  await outbox.add([make('a.bin', 10).path]);
  assert.equal((await control.next()).t, 'offer');
  await until(() => outbox.state().stage === 'waiting');
  assert.equal(server.online.size, 0, 'a link that does not answer is dropped');
  const back = await pair({ can });
  assert.equal((await back.control.next()).t, 'offer', 'and it is offered again');
  outbox.cancel();
});

test('a phone in the background is asked now and then whether it is still there', async (t) => {
  const { server, control } = await ready(t);
  control.send({ t: 'quiet' });
  assert.deepEqual(await control.next(), { t: 'pong' });
  const [c] = server.online.values();
  server.keepAlive();
  assert.equal(control.lines.length, 0);
  c.heard -= 60_000;
  server.keepAlive();
  assert.deepEqual(await control.next(), { t: 'ping' });
});

test('with two phones connected it asks which one', async (t) => {
  const { server, make, pair } = await ready(t);
  const two = await pair({ can, phone: { id: 'phone-0002-other', name: 'Other', platform: 'android' } });
  await until(() => server.receivers().length === 2);
  const outbox = new Outbox({ server });
  await outbox.add([make('a.bin', 10).path]);
  assert.equal(outbox.state().stage, 'choose');
  outbox.choose('phone-0002-other');
  assert.equal((await two.control.next()).t, 'offer');
  outbox.cancel();
});

test('it tells phones where it is, and hides its name when asked to', async (t) => {
  const { server, settings } = await setup(t);
  const phone = dgram.createSocket('udp4');
  t.after(() => phone.close());
  const heard = [];
  phone.on('message', (m) => heard.push(JSON.parse(m)));
  await new Promise((r) => phone.bind(0, '127.0.0.1', r));
  server.announcePort = phone.address().port;
  settings.phones = [{ id: 'phone-0003-away', name: 'Away', address: '127.0.0.1', token: 'x' }];
  await server.announce();
  await until(() => heard.length > 0);
  assert.deepEqual(heard[0], { flash: 1, q: 'here', id: server.identity.id, port: server.port, name: 'Test Mac' });
  settings.discoverable = false;
  await server.announce();
  await until(() => heard.length > 1);
  assert.equal(heard[1].name, undefined);
});

test('it notices when macOS keeps it off the local network, and when it is let back on', async (t) => {
  const { server, settings } = await setup(t);
  server.announcePort = 9;
  // What macOS really does until the person clicks Allow: the network's own shared address
  // and the router look fine, everything else is refused.
  let allowed = false;
  const sent = [];
  server.udp.send = (text, _port, to, done) => {
    sent.push([to, String(text)]);
    done(!allowed && to === '255.255.255.255' ? Object.assign(new Error(), { code: 'EHOSTUNREACH' }) : null);
  };
  await server.announce();
  assert.equal(server.blocked, true);
  allowed = true;
  await server.announce();
  assert.equal(server.blocked, false);
  settings.discoverable = false;
  sent.length = 0;
  await server.announce();
  assert.deepEqual(sent.filter(([to]) => to === '255.255.255.255'), [['255.255.255.255', '']]);
});

test('the Bluetooth beacon says what the phone expects', () => {
  // The same value is checked in android/app/src/test/.../FlashTest.kt.
  assert.equal(beaconId({ address: '192.168.29.211', port: 48620, id: 'b5a7c2de-0001-4000-8000-000000000001', open: true }), '464C4153-4801-C0A8-1DD3-BDEC' + crypto.createHash('sha256').update('b5a7c2de-0001-4000-8000-000000000001').digest('hex').slice(0, 8).toUpperCase());
  assert.deepEqual(broadcastAddresses({
    en0: [{ family: 'IPv4', address: '10.2.33.39', netmask: '255.255.224.0' }], lo0: [{ family: 'IPv4', address: '127.0.0.1', netmask: '255.0.0.0', internal: true }],
  }), ['10.2.63.255']);
});
