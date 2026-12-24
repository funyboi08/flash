// The icon in Finder's toolbar before and after an update, on scratch settings: the real Finder isn't touched.
// Needs build/flash-helper (npm run helper).
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const helper = path.join(__dirname, '../build/flash-helper');
const skip = process.platform !== 'darwin' || !fs.existsSync(helper) || !fs.existsSync(path.join(helper, '../flash-button'));
const KEY = 'NSToolbar Configuration Browser';

/** The old kind of alias Finder keeps beside each icon, with nothing in it but the path. */
function alias(file) {
  const tag = (n, data) => {
    const head = Buffer.alloc(4);
    head.writeInt16BE(n, 0); head.writeInt16BE(data.length, 2);
    return Buffer.concat([head, data, Buffer.alloc(data.length % 2)]);
  };
  const short = (text, size) => { const b = Buffer.alloc(size); b[0] = b.write(text.slice(0, size - 1), 1); return b; };
  const fixed = Buffer.alloc(150);
  fixed.writeInt16BE(2, 6); // version
  fixed.writeInt16BE(1, 8); // a folder
  short('Disk', 28).copy(fixed, 10);
  fixed.write('H+', 42, 'latin1');
  short(path.basename(file), 64).copy(fixed, 50);
  fixed.writeInt16BE(-1, 130); fixed.writeInt16BE(-1, 132);
  const all = Buffer.concat([fixed, tag(18, Buffer.from(file.slice(1))), tag(19, Buffer.from('/')), tag(-1, Buffer.alloc(0))]);
  all.writeInt16BE(all.length, 4);
  return all;
}

/** An app's address by its number on the disk, which is how Finder saves it. */
const byNumber = (file) => execFileSync('osascript', ['-l', 'JavaScript', '-e',
  `ObjC.import('Foundation'); $.NSURL.fileURLWithPath(${JSON.stringify(file)}).fileReferenceURL.absoluteString.js`]).toString().trim();

function scratch(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flash-finder-')));
  const domain = path.join(home, 'finder.plist');
  const flash = path.join(home, 'Applications/Flash.app');
  const button = path.join(home, 'Finder/Flash.app');
  const install = () => { fs.rmSync(flash, { recursive: true, force: true }); fs.mkdirSync(path.join(flash, 'Contents'), { recursive: true }); };
  install();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const xml = (entries) => Object.entries(entries).map(([at, [url, data]]) => `<key>${at}</key><dict><key>_CFURLString</key><string>${url}</string><key>_CFURLStringType</key><integer>15</integer>${
    data ? `<key>_CFURLAliasData</key><data>${data.toString('base64')}</data>` : ''}</dict>`).join('');
  return {
    home, flash, button, install,
    write(names, entries) {
      fs.writeFileSync(domain, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>${KEY}</key><dict><key>TB Item Identifiers</key><array>${
        names.map((n) => `<string>${n}</string>`).join('')}</array><key>TB Item Plists</key><dict>${xml(entries)}</dict></dict></dict></plist>`);
    },
    read() {
      const all = JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e', `ObjC.import('Foundation');
        const c = $.NSDictionary.dictionaryWithContentsOfFile(${JSON.stringify(domain)}).objectForKey(${JSON.stringify(KEY)});
        const p = ObjC.unwrap(c.objectForKey('TB Item Plists')) || {};
        JSON.stringify({ names: ObjC.deepUnwrap(c.objectForKey('TB Item Identifiers')), at: Object.fromEntries(Object.keys(p).map((k) => [k, p[k].objectForKey('_CFURLString').js])) })`]));
      return all;
    },
    ask: (what) => execFileSync(helper, ['finder', what, flash, button], { env: { ...process.env, FLASH_FINDER_DOMAIN: domain } }).toString().trim(),
  };
}

const ICON = 'com.apple.finder.loc ';
const BAR = ['com.apple.finder.BACK', 'com.apple.finder.AirD', ICON, ICON, 'com.apple.finder.SRCH'];

test('the button goes beside AirDrop, stays there through updates and is never added twice', { skip }, (t) => {
  const f = scratch(t);
  f.write(BAR.filter((n) => n !== ICON), {});
  assert.equal(f.ask('status'), 'missing');
  assert.equal(f.ask('add'), 'changed');
  assert.deepEqual(f.read(), { names: BAR.toSpliced(3, 1), at: { 2: `file://${f.button}/` } });
  const number = byNumber(f.button);
  f.write(BAR.toSpliced(3, 1), { 2: [number, alias(f.button)] }); // Finder saves it its own way
  f.install(); // an update puts another Flash in the place of this one
  assert.equal(f.ask('status'), 'there');
  assert.equal(f.ask('add'), 'unchanged');
  assert.equal(byNumber(f.button), number);
  assert.equal(f.ask('remove'), 'changed');
  assert.deepEqual(f.read(), { names: BAR.filter((n) => n !== ICON), at: {} });
});

test('the icon from Flash 0.5 and earlier, which was the app itself, becomes the button in the same place', { skip }, (t) => {
  const f = scratch(t);
  const other = path.join(f.home, 'Other.app'); fs.mkdirSync(other);
  const others = byNumber(other);
  const turned = { names: BAR, at: { 2: `file://${f.button}/`, 3: others } }; // still one icon, and the neighbour as it was
  f.write(BAR, { 2: [byNumber(f.flash), alias(f.flash)], 3: [others, alias(other)] });
  assert.equal(f.ask('status'), 'lost');
  assert.equal(f.ask('add'), 'changed');
  assert.deepEqual(f.read(), turned);

  f.write(BAR, { 2: [byNumber(f.flash), alias(f.flash)], 3: [others, alias(other)] });
  fs.renameSync(f.flash, path.join(f.home, 'gone.app')); // keeps the number taken, so the new one can't get it
  f.install();
  fs.rmSync(path.join(f.home, 'gone.app'), { recursive: true });
  assert.equal(f.ask('status'), 'lost');
  assert.equal(f.ask('add'), 'changed');
  assert.equal(f.ask('status'), 'there');
  assert.deepEqual(f.read(), turned);
  assert.equal(f.ask('add'), 'unchanged');
});

test('the button is an app with an icon for light and one for dark windows, and knows where Flash is', { skip }, (t) => {
  const f = scratch(t);
  f.write(BAR.filter((n) => n !== ICON), {});
  f.ask('add');
  const info = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', path.join(f.button, 'Contents/Info.plist')]));
  assert.equal(info.FlashApp, f.flash);
  assert.equal(info.CFBundleDocumentTypes[0].LSHandlerRank, 'None'); // takes everything, but isn't offered under Open With
  fs.accessSync(path.join(f.button, 'Contents/MacOS/Flash'), fs.constants.X_OK);
  const fork = fs.readFileSync(path.join(f.button, 'Icon\r/..namedfork/rsrc'));
  const icon = fs.readFileSync(path.join(helper, '../finder.icns'));
  assert.ok(fork.includes(icon));
  assert.ok(icon.includes(Buffer.from('fdd92fa8', 'hex'))); // the dark one
  assert.match(execFileSync('xattr', ['-px', 'com.apple.FinderInfo', f.button]).toString(), /^00 00 00 00 00 00 00 00 04 00/);

  // Flash was moved, and the button lost its icon: adding again puts both right.
  const before = fs.statSync(f.button).mtimeMs;
  f.ask('add');
  assert.equal(fs.statSync(f.button).mtimeMs, before); // nothing to do, nothing touched
  fs.rmSync(path.join(f.button, 'Icon\r'));
  f.ask('add');
  assert.ok(fs.readFileSync(path.join(f.button, 'Icon\r/..namedfork/rsrc')).equals(fork));
});

test('the old Flash was moved or thrown away: the icon doesn’t follow it', { skip }, (t) => {
  for (const [to, known] of [['Elsewhere/Flash.app', true], ['.Trash/Flash.app', false], ['.Trash/Flash 10.41.07.app', false]]) {
    const f = scratch(t);
    const old = path.join(f.home, to);
    const number = byNumber(f.flash);
    fs.mkdirSync(path.dirname(old), { recursive: true });
    fs.renameSync(f.flash, old);
    f.install();
    f.write(BAR.toSpliced(3, 1), { 2: [number, alias(known ? f.flash : old)] }); // Finder may already have saved the new place
    assert.equal(f.ask('status'), 'lost', to);
    assert.equal(f.ask('add'), 'changed');
    assert.deepEqual(f.read().at, { 2: `file://${f.button}/` });
  }
});

test('other icons are left alone, and a removed icon stays away', { skip }, (t) => {
  const f = scratch(t);
  const near = path.join(f.home, 'Flash Player.app'); fs.mkdirSync(near);
  f.write(BAR.toSpliced(3, 1), { 2: [byNumber(near), alias(near)] });
  assert.equal(f.ask('status'), 'missing');
  f.write(['com.apple.finder.BACK', 'com.apple.finder.AirD', 'com.apple.finder.SRCH'], {});
  assert.equal(f.ask('status'), 'missing');
});

test('an icon from before an update can be taken away', { skip }, (t) => {
  const f = scratch(t);
  f.write(BAR.toSpliced(3, 1), { 2: ['file:///.file/id=6571367.1/', alias(f.flash)] });
  assert.equal(f.ask('status'), 'lost');
  assert.equal(f.ask('remove'), 'changed');
  assert.deepEqual(f.read(), { names: ['com.apple.finder.BACK', 'com.apple.finder.AirD', 'com.apple.finder.SRCH'], at: {} });
});
