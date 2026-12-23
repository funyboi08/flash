// Measures the landing animation: drives the real app with a pretend phone whose
// messages arrive the way Wi-Fi delivers them (in clumps), records where the card is
// on every frame, and adds up the processor time. Saves nothing outside a temp folder.
// Run: npx electron test/smooth.js
const { app, BrowserWindow, screen } = require('electron');
const crypto = require('crypto');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');

const net = require('../src/net');
net.PORT = 0; net.DISCOVERY_PORT = 0; // stay clear of a Flash that is already running
const { FlashServer } = require('../src/server');
let server;
const start = FlashServer.prototype.start;
FlashServer.prototype.start = function () { server = this; return start.call(this); };

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-smooth-'));
fs.mkdirSync(path.join(home, 'data')); fs.mkdirSync(path.join(home, 'Landed'));
app.setPath('userData', path.join(home, 'data'));
const token = crypto.randomBytes(32).toString('base64url');
const phone = { id: 'smooth-phone-1', name: 'Test phone', platform: 'android' };
fs.writeFileSync(path.join(home, 'data', 'settings.json'), JSON.stringify({
  saveDir: path.join(home, 'Landed'), ripple: true, flash: true,
  phones: [{ ...phone, token: crypto.createHash('sha256').update(token).digest('hex'), pairedAt: 1, lastSeen: 1 }],
}));
require('../src/main.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const windowServer = () => new Promise((ok) => execFile('/bin/ps', ['-axo', 'time,comm'], (_e, out) => {
  const line = String(out).split('\n').find((l) => l.endsWith('WindowServer')) ?? '0:00.00 ';
  ok(line.trim().split(/\s+/)[0].split(':').reduce((n, v) => n * 60 + Number(v), 0));
}));
const cpu = () => app.getAppMetrics().reduce((n, p) => n + p.cpu.cumulativeCPUUsage, 0);
async function spend(name, work) {
  const [a, wa, t] = [cpu(), await windowServer(), Date.now()];
  const result = await work();
  const s = (Date.now() - t) / 1000;
  console.log(`${name.padEnd(34)} Flash ${((cpu() - a) / s * 100).toFixed(1).padStart(5)}%   WindowServer ${((await windowServer() - wa) / s * 100).toFixed(1).padStart(5)}%   over ${s.toFixed(1)} s`);
  return result;
}
const rms = (v) => Math.sqrt(v.reduce((n, x) => n + x * x, 0) / Math.max(1, v.length));

app.whenReady().then(async () => {
  try {
    await wait(2500);
    for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('window.html')) w.close();
    const overlay = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('overlay.html'));
    const run = (code) => overlay.webContents.executeJavaScript(code);
    await run(`(() => { window.__log = []; const f = (t) => {
      const c = document.querySelector('.card');
      if (c && c.style.visibility !== 'hidden') { const r = c.getBoundingClientRect(); if (r.right > 0 && r.left < innerWidth) __log.push([t, r.left + r.width / 2, r.top + r.height / 2]); }
      if (window.__on) requestAnimationFrame(f); };
      window.__watch = (on) => { window.__on = on; if (on) { __log.length = 0; requestAnimationFrame(f); } }; })()`);
    const open = () => new Promise((ok) => {
      const s = tls.connect({ host: '127.0.0.1', port: server.port, rejectUnauthorized: false }, () => ok(s));
      s.on('error', () => {}); s.resume();
    });
    const say = (s, m) => s.write(JSON.stringify(m) + '\n');
    const c = await open();
    say(c, { t: 'hello', v: 1, phone, token }); say(c, { t: 'control' });
    await wait(1200);
    await spend('Idle, connected', () => wait(2500));

    const thumb = require('electron').nativeImage.createFromPath(path.join(__dirname, '../../design/flash-icon.png')).resize({ width: 420 }).toJPEG(78).toString('base64');
    const carry = async ({ drop, measure }) => {
      const xfer = crypto.randomUUID();
      const size = 6_000_000;
      say(c, { t: 'carry', phase: 'start', xfer, card: { name: 'IMG_2041.jpg', size, aspect: 1, thumb } });
      const f = await open();
      say(f, { t: 'hello', v: 1, phone, token }); say(f, { t: 'file', xfer, name: 'IMG_2041.jpg', size });
      f.write(crypto.randomBytes(size));
      await wait(500);
      if (measure) await run('__watch(true)');
      // A steady hand, sampled 120 times a second, delivered in clumps up to 70 ms apart.
      let queue = []; let seed = 7;
      const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const from = Date.now();
      let release = from;
      while (Date.now() - from < 2600) {
        const p = (Date.now() - from) / 2600;
        const e = p * p * (3 - 2 * p);
        queue.push({ t: 'carry', phase: 'move', xfer, edge: 'left', near: Math.min(1, e * 1.3), out: Math.min(1, e), along: 0.3 + 0.4 * p, at: Date.now() - from });
        if (Date.now() >= release) { for (const m of queue) say(c, m); queue = []; release = Date.now() + 8 + 62 * random() ** 2; }
        await wait(8);
      }
      for (const m of queue) say(c, m);
      if (measure) { await wait(200); await run('__watch(false)'); }
      return () => say(c, { t: 'carry', phase: drop ? 'drop' : 'cancel', xfer, edge: 'left', out: 1, along: 0.7, speed: 3 });
    };

    let end = await spend('Carrying a card', () => carry({ drop: true, measure: true }));
    const log = await run('__log');
    await spend('Card held still', () => wait(2500));
    await spend('Drop, ripple and landing', async () => { end(); await wait(2600); });
    console.log('overlay hidden after landing:', !overlay.isVisible());
    await spend('Afterwards', () => wait(2500));

    const gaps = log.slice(1).map((f, i) => f[0] - log[i][0]);
    const hz = screen.getPrimaryDisplay().displayFrequency || 60;
    const late = gaps.filter((g) => g > 1500 / hz).length;
    // Smooth motion changes speed gently. Jumps in speed between frames are what the eye reads as stutter.
    const speed = log.slice(1).map((f, i) => Math.hypot(f[1] - log[i][1], f[2] - log[i][2]) / Math.max(1, f[0] - log[i][0]) * 1000);
    const jerk = speed.slice(1).map((v, i) => v - speed[i]);
    const still = speed.slice(5, -15).filter((v) => v < 5).length;
    const worst = gaps.indexOf(Math.max(...gaps));
    console.log(`longest gap came at frame ${worst} of ${gaps.length}; biggest speed jump at frame ${jerk.map(Math.abs).indexOf(Math.max(...jerk.map(Math.abs)))}`);
    console.log(`frames ${log.length} at ${hz} Hz, late ${late}, longest gap ${Math.max(...gaps).toFixed(1)} ms`);
    console.log(`speed ${(speed.reduce((a, b) => a + b, 0) / speed.length).toFixed(0)} px/s on average, jumps between frames ${rms(jerk).toFixed(0)} px/s, frames where it stood still ${still}`);

    // Pick a card up and put it straight back, without moving it.
    const xfer = crypto.randomUUID();
    say(c, { t: 'carry', phase: 'start', xfer, card: { name: 'a.jpg', size: 10, aspect: 1, thumb } });
    await wait(900);
    say(c, { t: 'carry', phase: 'cancel', xfer });
    await wait(1200);
    console.log('overlay hidden after lift and put back:', !overlay.isVisible());
    await spend('After lift and put back', () => wait(2500));
  } catch (e) { console.log('FAILED', e.stack); }
  fs.rmSync(home, { recursive: true, force: true });
  app.exit(0);
});
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 60_000);
