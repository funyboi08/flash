// Small pure helpers: addresses, pairing codes and safe file names.
const os = require('os');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const PORT = 48620;
const DISCOVERY_PORT = 48621;

const isPrivate = (ip) => {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
};

/** The IPv4 address phones on the same Wi-Fi should use, or null when offline. */
function localAddress(interfaces = os.networkInterfaces()) {
  const found = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list || []) {
      if (a.internal || (a.family !== 'IPv4' && a.family !== 4) || a.address.startsWith('169.254.')) continue;
      let score = 0;
      if (/^(en|eth|wl|wi-?fi)/i.test(name)) score += 4;
      if (isPrivate(a.address)) score += 2;
      if (/^(utun|tun|tap|bridge|vmnet|vbox|docker|awdl|llw)/i.test(name)) score -= 6;
      found.push({ address: a.address, name, score });
    }
  }
  found.sort((x, y) => y.score - x.score || x.name.localeCompare(y.name, 'en', { numeric: true }));
  return found[0]?.address ?? null;
}

/** Everyone on the local networks, for messages meant for all of them. */
function broadcastAddresses(interfaces = os.networkInterfaces()) {
  const found = new Set();
  for (const [name, list] of Object.entries(interfaces)) {
    if (/^(utun|tun|tap|awdl|llw|vmnet|vbox|docker)/i.test(name)) continue;
    for (const a of list || []) {
      if (a.internal || (a.family !== 'IPv4' && a.family !== 4) || a.address.startsWith('169.254.')) continue;
      const mask = a.netmask.split('.').map(Number);
      found.add(a.address.split('.').map((n, i) => (Number(n) & mask[i]) | (~mask[i] & 255)).join('.'));
    }
  }
  return [...found];
}

/** The router. When this computer uses a phone's hotspot, that is the phone itself. */
const routerAddress = () => new Promise((ok) => {
  if (process.platform !== 'darwin') return ok(null);
  execFile('/sbin/route', ['-n', 'get', 'default'], { timeout: 3000 }, (_e, out) => ok(/gateway: (\d+(?:\.\d+){3})/.exec(out)?.[1] ?? null));
});

/**
 * What the Bluetooth beacon says, packed into a service UUID because that is what a phone
 * can filter on: "FLASH", 1 if new phones are welcome, address, port, start of the id's hash.
 */
function beaconId({ address, port, id, open }) {
  const b = Buffer.alloc(16);
  b.write('FLASH', 'latin1');
  b[5] = open ? 1 : 0;
  address.split('.').forEach((n, i) => { b[6 + i] = Number(n); });
  b.writeUInt16BE(port, 10);
  crypto.createHash('sha256').update(id).digest().copy(b, 12, 0, 4);
  return b.toString('hex').toUpperCase().replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

// A six-digit code is the last two parts of the address plus a check digit.
// The phone fills in the first two parts from its own address, so the code works
// on any network where both share them, even one that blocks discovery.
const checkDigit = (five) => [...five].reduce((sum, d, i) => sum + Number(d) * (i % 2 ? 1 : 3), 7) % 10;

function codeFor(ip) {
  const p = ip.split('.').map(Number);
  const five = String(p[2] * 256 + p[3]).padStart(5, '0');
  return five + checkDigit(five);
}

function hostPartFromCode(code) {
  if (!/^\d{6}$/.test(code)) return null;
  const five = code.slice(0, 5);
  const n = Number(five);
  if (n > 65535 || checkDigit(five) !== Number(code[5])) return null;
  return [n >> 8, n & 255];
}

/** Turns whatever name the phone sent into one that is safe inside the save folder. */
function safeName(raw) {
  let name = String(raw ?? '').normalize('NFC').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  name = name.split(/[\\/]/).pop().replace(/[:*?"<>|]/g, '-').replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  if (!name) return 'File';
  const ext = path.extname(name).slice(0, 20);
  let stem = name.slice(0, name.length - path.extname(name).length);
  while (Buffer.byteLength(stem + ext) > 200) stem = [...stem].slice(0, -1).join('');
  return (stem || 'File') + ext;
}

/** Moves a finished download into place without ever replacing an existing file. */
async function moveInto(temp, dir, name) {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 10000; i++) {
    const target = path.join(dir, i === 1 ? name : `${stem} ${i}${ext}`);
    try {
      await fs.promises.link(temp, target); // fails when the target exists
      await fs.promises.unlink(temp);
      return target;
    } catch (e) {
      if (e.code === 'EEXIST') continue;
      // Disks without hard links (exFAT, network shares).
      if (fs.existsSync(target)) continue;
      await fs.promises.rename(temp, target);
      return target;
    }
  }
  throw new Error('Too many files with the same name');
}

module.exports = {
  PORT, DISCOVERY_PORT, localAddress, broadcastAddresses, routerAddress, beaconId,
  codeFor, hostPartFromCode, safeName, moveInto,
};
