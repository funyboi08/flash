// Settings and identity on disk.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

function computerName() {
  if (process.platform === 'darwin') {
    try { return execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8' }).trim(); } catch {}
  }
  return os.hostname().replace(/\.local$/, '') || 'My computer';
}

const read = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

function writeAtomic(file, value, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.new`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode });
  fs.renameSync(temp, file);
}

function openSettings(dir, defaults) {
  const file = path.join(dir, 'settings.json');
  const saved = read(file) ?? {};
  const data = {
    name: computerName(), discoverable: true, edge: 'auto',
    ripple: true, place: true, flash: true, bluetooth: true, direct: 'ask', phones: [], landings: [], ...defaults, ...saved,
  };
  if (!Array.isArray(data.phones)) data.phones = [];
  if (!Array.isArray(data.landings)) data.landings = [];
  if (!fs.existsSync(data.saveDir)) data.saveDir = defaults.saveDir;
  if (!saved.saveDir) data.setup = {}; // the welcome steps already taken, until all of them are; see setup.js
  let timer = null;
  const flush = () => { clearTimeout(timer); timer = null; writeAtomic(file, data); };
  const save = () => { timer ??= setTimeout(flush, 200); };
  return { data, save, flush, firstRun: !saved.saveDir };
}

async function openIdentity(dir, create) {
  const file = path.join(dir, 'identity.json');
  const saved = read(file);
  if (saved?.key && saved.cert && saved.id) return saved;
  const made = await create();
  writeAtomic(file, made);
  return made;
}

module.exports = { openSettings, openIdentity };
