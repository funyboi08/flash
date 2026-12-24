// Opens the real app with throwaway settings, drives it with a pretend phone and
// saves pictures of every screen. Run: npx electron test/look.js <output folder>
// With FLASH_BACK=colour, white or dark the pictures are photos of the screen, glass included.
const { app, BrowserWindow, ipcMain } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { photograph } = require('./stage');

const out = process.argv.at(-1);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-look-'));
const saves = path.join(home, 'Landed');
fs.mkdirSync(saves);
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', path.join(home, 'data'));
fs.mkdirSync(path.join(home, 'data'));
fs.writeFileSync(path.join(home, 'data', 'settings.json'), JSON.stringify({ saveDir: saves }));
const net = require('../src/net');
net.PORT = 0; net.DISCOVERY_PORT = 0; // stay clear of a Flash that is already running
const { FlashServer } = require('../src/server');
let server;
const begin = FlashServer.prototype.start;
FlashServer.prototype.start = function () { server = this; return begin.call(this); };
require('../src/main.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const find = (t) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(t));
const errors = [];
app.on('web-contents-created', (_e, c) => c.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') errors.push(e.message); }));

async function shot(name, w) {
  if (process.env.FLASH_BACK && !w.webContents.getURL().includes('overlay')) return photograph(w, path.join(out, `${name}.png`));
  const image = await w.webContents.capturePage();
  fs.writeFileSync(path.join(out, `${name}.png`), image.toPNG());
}

app.whenReady().then(async () => {
  try {
    await wait(1800);
    const win = find('window.html');
    await shot('1-window', win);

    const open = () => new Promise((ok) => {
      const s = tls.connect({ host: '127.0.0.1', port: server.port, rejectUnauthorized: false }, () => ok(s));
      s.lines = []; let b = '';
      s.on('data', (d) => { b += d; for (let i; (i = b.indexOf('\n')) >= 0; b = b.slice(i + 1)) s.lines.push(JSON.parse(b.slice(0, i))); });
      s.on('error', (e) => errors.push(e.message));
    });
    const say = (s, m) => s.write(JSON.stringify(m) + '\n');
    const phone = { id: 'look-phone-1', name: 'OnePlus Nord 5', platform: 'android' };
    const c = await open();
    say(c, { t: 'hello', v: 1, phone, can: ['get'] }); say(c, { t: 'pair' });
    await wait(1200);
    await shot('2-allow', find('prompt.html'));
    await shot('3-pairing-light', find('overlay.html'));
    await find('prompt.html').webContents.executeJavaScript("document.getElementById('yes').click()", true);
    await wait(150);
    await shot('4-connect-flash', find('overlay.html'));
    const token = c.lines.find((l) => l.t === 'paired')?.token;
    if (!token) throw new Error('Allow did not pair');
    say(c, { t: 'control' });
    await wait(900);

    const xfer = crypto.randomUUID();
    const size = 13_000_000;
    const picture = fs.readFileSync(path.join(__dirname, '../../design/flash-icon.png'));
    const thumb = require('electron').nativeImage.createFromBuffer(picture).resize({ width: 320 }).toJPEG(80).toString('base64');
    say(c, { t: 'carry', phase: 'start', xfer, card: { name: '337474.mp4', size, aspect: 1, video: true, thumb } });
    const f = await open();
    say(f, { t: 'hello', v: 1, phone, token }); say(f, { t: 'file', xfer, name: '337474.mp4', size });
    f.write(crypto.randomBytes(size));
    for (let i = 0; i <= 20; i++) { say(c, { t: 'carry', phase: 'move', xfer, edge: 'left', near: i / 20, out: i / 40, along: 0.45 }); await wait(16); }
    await wait(350);
    const overlay = find('overlay.html');
    await shot('5-carry', overlay);
    if (fs.readdirSync(saves).some((n) => !n.startsWith('.'))) throw new Error('file showed up before the drop');
    say(c, { t: 'carry', phase: 'drop', xfer, edge: 'left', out: 0.5, along: 0.45, speed: 4 });
    await wait(230);
    await shot('6-ripple', overlay);
    await wait(420);
    await shot('7-landed', overlay);
    await wait(1800);
    if (overlay.isVisible()) throw new Error('the overlay did not hide itself');
    if (fs.statSync(path.join(saves, '337474.mp4')).size !== size) throw new Error('wrong size');

    await win.webContents.executeJavaScript("document.getElementById('code').click()", true);
    await wait(300);
    await shot('8-window-connected', win);
    await win.webContents.executeJavaScript('document.body.scrollTo(0, 9999)');
    await wait(300);
    await shot('9-window-bottom', win);
    await win.webContents.executeJavaScript('document.body.scrollTo(0, 0)');

    // The other way: two files dropped on Flash's icon, fetched slowly enough to see.
    const panel = () => find('send.html');
    const photo = path.join(home, 'Beach at sunset.png');
    fs.copyFileSync(path.join(__dirname, '../../design/flash-icon.png'), photo);
    const big = path.join(home, 'Reel.bin');
    fs.writeFileSync(big, crypto.randomBytes(24_000_000));
    const fetch = async (xfer, slow) => {
      const s = await open();
      let got = 0; let size = null; let seen = Buffer.alloc(0);
      s.removeAllListeners('data');
      await new Promise((ok) => {
        s.on('data', (d) => {
          if (size === null) {
            seen = Buffer.concat([seen, d]);
            const text = seen.toString('latin1');
            const at = text.indexOf('{"t":"file"');
            const nl = at < 0 ? -1 : text.indexOf('\n', at);
            if (nl < 0) return;
            size = JSON.parse(text.slice(at, nl)).size;
            got = seen.length - nl - 1;
          } else got += d.length;
          if (slow) { s.pause(); setTimeout(() => s.resume(), 3); }
          if (got >= size) { say(s, { t: 'got', xfer }); ok(); }
        });
        say(s, { t: 'hello', v: 1, phone, token }); say(s, { t: 'get', xfer });
      });
    };
    const offers = () => c.lines.filter((l) => l.t === 'offer');
    for (const f of [photo, big]) app.emit('open-file', { preventDefault() {} }, f);
    await wait(1100);
    if (offers().length !== 1 || !offers()[0].thumb) throw new Error('no offer, or no picture with it');
    await fetch(offers()[0].xfer);
    await wait(300);
    const slow = fetch(offers()[1].xfer, true);
    await wait(700);
    await shot('10-sending', panel());
    await slow;
    await wait(400);
    await shot('11-landed-on-phone', panel());
    await wait(3600);
    if (panel()) throw new Error('the send panel did not close itself');

    // Two slow files from the phone, with a third going the other way. Cancel stops one and leaves the others alone.
    const coming = () => find('get.html');
    const slowly = async (name, from, to) => {
      const id = crypto.randomUUID();
      say(c, { t: 'carry', phase: 'start', xfer: id, card: { name, size: 1_200_000_000, aspect: 1, video: true, thumb } });
      const s = await open();
      say(s, { t: 'hello', v: 1, phone, token }); say(s, { t: 'file', xfer: id, name, size: 1_200_000_000, resume: true });
      say(c, { t: 'carry', phase: 'drop', xfer: id, edge: 'left', out: 0.5, along: 0.45, speed: 1 });
      s.write(Buffer.alloc(from));
      s.pour = setInterval(() => { if (!s.destroyed) s.write(Buffer.alloc(to)); }, 250);
      s.on('close', () => clearInterval(s.pour));
      return s;
    };
    const one = await slowly('318054.mp4', 300_000_000, 1_000_000);
    await wait(5200);
    if (!coming()) throw new Error('no panel for a slow file');
    await shot('17-receiving', coming());
    const two = await slowly('A rather long name for a holiday film.mov', 20_000_000, 400_000);
    app.emit('open-file', { preventDefault() {} }, big);
    await wait(3400);
    await shot('18-receiving-two', coming());
    if (!panel()) throw new Error('no send panel');
    await shot('19-sending-cancel', panel());
    const [upper, lower] = [panel().getBounds(), coming().getBounds()];
    if (lower.y < upper.y + upper.height - 16) throw new Error(`the panels overlap: ${JSON.stringify([upper, lower])}`);
    const press = (w, what) => w.webContents.executeJavaScript(`document.querySelector('${what}').click()`, true);
    await press(coming(), '.stop');
    await wait(700);
    if (one.lines.at(-1)?.t !== 'error' || !one.destroyed) throw new Error('Cancel did not stop the file');
    if (two.destroyed || server.transfers.size !== 1) throw new Error('Cancel stopped the other file too');
    await press(panel(), '#stop');
    await wait(500);
    if (panel()) throw new Error('Cancel did not stop sending');
    await shot('20-one-left', coming());
    await press(coming(), '.stop');
    await wait(900);
    if (coming()) throw new Error('the receiving panel stayed open');
    if (server.transfers.size || fs.readdirSync(saves).some((n) => n.endsWith('.part'))) throw new Error('something was left behind');
    if (overlay.isVisible()) throw new Error('the overlay stayed after Cancel');

    // A big file on slow Wi-Fi: the question, a no, a yes, and the switch that remembers it.
    const answers = () => c.lines.filter((l) => l.t === 'direct').map((l) => l.go);
    const ask = async (button) => {
      say(c, { t: 'direct', want: true, name: '318054.mp4', seconds: 341 });
      await wait(1000);
      const box = find('prompt.html');
      if (box) { await shot('14-direct-question', box); await box.webContents.executeJavaScript(`document.getElementById('${button}').click()`, true); }
      await wait(400);
      return !!box;
    };
    if (!await ask('no') || answers().join() !== 'no') throw new Error('Not Now did not say no');
    if (!await ask('yes') || answers().join() !== 'no,ready') throw new Error('the direct link was not accepted');
    if (await ask('yes') || answers().join() !== 'no,ready,ready') throw new Error('it asked again after a yes');
    if (find('prompt.html')) throw new Error('the question stayed open');
    const flip = () => win.webContents.executeJavaScript("document.querySelector('[data-key=direct]').click()", true);
    await flip(); await wait(300);
    if (await ask('yes') || answers().at(-1) !== 'no') throw new Error('the switch did not turn it off');
    await win.webContents.executeJavaScript("document.getElementById('direct-row').scrollIntoView({ block: 'center' })"); await wait(300);
    await shot('15-direct-off', win);
    await flip(); await wait(300);
    if (await win.webContents.executeJavaScript("document.querySelector('[data-key=direct]').getAttribute('aria-checked')") !== 'true') throw new Error('the switch did not turn it back on');
    await shot('16-direct-on', win);
    await win.webContents.executeJavaScript('document.body.scrollTo(0, 0)');

    c.destroy();
    await wait(300);
    app.emit('open-file', { preventDefault() {} }, photo);
    await wait(1200);
    await shot('12-waiting', panel());
    await panel().webContents.executeJavaScript("document.getElementById('close').click()", true);
    await wait(400);
    if (panel()) throw new Error('Cancel did not close the panel');
    await shot('13-window-after', win);
    console.log('LOOK OK');
  } catch (e) { console.log('LOOK FAILED', e.message); }
  if (errors.length) console.log('PAGE ERRORS', errors);
  fs.rmSync(home, { recursive: true, force: true });
  app.exit(0);
});
setTimeout(() => { console.log('LOOK TIMEOUT'); app.exit(1); }, 55_000);
