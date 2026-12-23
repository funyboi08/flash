const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { setupRows } = require('../src/setup');
const { openSettings } = require('../src/settings');

const fresh = { move: null, folder: undefined, wifi: undefined, bluetooth: undefined, finder: undefined, phone: undefined };
const line = (rows) => rows.map((r) => `${r.id}:${r.is}${r.current ? '*' : ''}`).join(' ');

test('a new computer starts at the first step that applies', () => {
  assert.equal(line(setupRows({}, fresh)), 'folder:todo* wifi:todo bluetooth:todo finder:todo phone:todo');
  assert.equal(line(setupRows({}, { ...fresh, move: undefined, finder: null })), 'move:todo* folder:todo wifi:todo bluetooth:todo phone:todo');
});

test('a step waits for macOS, can get stuck, and moves on by itself once it is allowed', () => {
  const taken = { folder: 'asked', wifi: 'asked' };
  assert.match(line(setupRows(taken, { ...fresh, folder: 'done' })), /wifi:busy\*/);
  assert.match(line(setupRows(taken, { ...fresh, folder: 'done', wifi: 'stuck' })), /wifi:stuck\*/);
  assert.match(line(setupRows(taken, { ...fresh, folder: 'done', wifi: 'done' })), /wifi:done bluetooth:todo\*/);
});

test('skipping goes on, and something done later counts as done', () => {
  assert.match(line(setupRows({ folder: 'skipped' }, { ...fresh, folder: 'stuck' })), /folder:skipped wifi:todo\*/);
  assert.match(line(setupRows({ finder: 'skipped' }, { ...fresh, finder: 'done' })), /finder:done/);
  const all = Object.fromEntries(['folder', 'wifi', 'bluetooth', 'finder', 'phone'].map((id) => [id, 'skipped']));
  assert.ok(!setupRows(all, fresh).some((r) => r.current));
});

test('only a computer that never had Flash is welcomed', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-setup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = openSettings(dir, { saveDir: dir });
  assert.deepEqual(first.data.setup, {});
  first.data.setup.wifi = 'asked';
  first.flush();
  assert.deepEqual(openSettings(dir, { saveDir: dir }).data.setup, { wifi: 'asked' }, 'half way, and Flash was opened again');
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ saveDir: dir, phones: [] }));
  assert.equal(openSettings(dir, { saveDir: dir }).data.setup, undefined, 'an older Flash was here');
});
