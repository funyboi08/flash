// The real app with throwaway settings, for trying it with an emulator or phone.
// It clicks Allow by itself. Run: npx electron test/host.js <output folder>
const { app, BrowserWindow } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const out = path.resolve(process.argv.at(-1));
const saves = path.join(out, 'Landed');
fs.mkdirSync(path.join(out, 'data'), { recursive: true });
fs.mkdirSync(saves, { recursive: true });
app.setPath('userData', path.join(out, 'data'));
if (!fs.existsSync(path.join(out, 'data', 'settings.json'))) {
  fs.writeFileSync(path.join(out, 'data', 'settings.json'), JSON.stringify({ saveDir: saves, name: 'MacBook Air' }));
}
// FLASH_PORT=48720 keeps it apart from a Flash that is already running on this computer.
if (process.env.FLASH_PORT) Object.assign(require('../src/net'), { PORT: +process.env.FLASH_PORT, DISCOVERY_PORT: 0 });
// FLASH_DEAF=1 leaves the phone's "who is there?" unanswered, like Wi-Fi or macOS can.
if (process.env.FLASH_DEAF) require('../src/net').DISCOVERY_PORT = 0;
const { FlashServer } = require('../src/server');
let server;
const begin = FlashServer.prototype.start;
FlashServer.prototype.start = function () { server = this; return begin.call(this); };
const emit = FlashServer.prototype.emit;
let moves = 0;
const log = (...a) => fs.appendFileSync(path.join(out, 'log.txt'), a.join(' ') + '\n');
const shot = async (name) => {
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('overlay.html'));
  if (w) fs.writeFileSync(path.join(out, `${name}.png`), (await w.webContents.capturePage()).toPNG());
};
FlashServer.prototype.emit = function (name, data, ...rest) {
  if (name === 'carry' && data.phase === 'move') moves++;
  if (name === 'carry' && data.phase !== 'move') {
    log('carry', data.phase, data.edge ?? '', `out=${data.out?.toFixed?.(2) ?? ''}`, `speed=${data.speed?.toFixed?.(2) ?? ''}`, `thumb=${data.thumb?.length ?? 0}`, `moves=${moves}`);
    if (data.phase === 'drop') { shot('at-drop'); setTimeout(() => shot('after-drop'), 260); moves = 0; }
  }
  if (name === 'landed') {
    log('landed', data.name, data.size, `${data.ms}ms`, crypto.createHash('md5').update(fs.readFileSync(data.file)).digest('hex'));
  }
  if (name === 'failed') log('failed', data.name, data.message);
  if (name === 'direct') log('phone says direct', JSON.stringify({ ...rest[0], pass: undefined }), Date.now());
  if (name === 'paired') log('paired', data.name);
  return emit.call(this, name, data, ...rest);
};
app.on('browser-window-created', (_e, w) => setTimeout(() => {
  if (!w.isDestroyed() && w.webContents.getURL().includes('prompt.html')) {
    log('asked');
    w.webContents.executeJavaScript("document.getElementById('yes').click()", true).catch(() => {});
  }
}, 2500));
require('../src/main.js');
app.whenReady().then(() => log('ready'));
// A line in send.txt is a file to drop on Flash's icon.
const inbox = path.join(out, 'send.txt');
fs.rmSync(inbox, { force: true });
setInterval(() => {
  if (!fs.existsSync(inbox)) return;
  const files = fs.readFileSync(inbox, 'utf8').split('\n').filter(Boolean);
  fs.rmSync(inbox);
  log('dropping', files.length);
  for (const f of files) app.emit('open-file', { preventDefault() {} }, f);
}, 200);
// A line in press.txt, like "get.html .stop", is a button to click in one of Flash's windows.
const button = path.join(out, 'press.txt');
fs.rmSync(button, { force: true });
setInterval(() => {
  if (!fs.existsSync(button)) return;
  const [file, what] = fs.readFileSync(button, 'utf8').trim().split(' ');
  fs.rmSync(button);
  const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes(file));
  log('pressing', what, w ? '' : '(no such window)');
  w?.webContents.executeJavaScript(`document.querySelector(${JSON.stringify(what)}).click()`, true).catch((e) => log('press failed', e.message));
}, 100);
let online = '';
setInterval(() => {
  const now = server ? [...server.online.values()].map((c) => `${c.phone.name}${c.gets ? '' : ' (old)'}`).join() : '';
  if (now !== online) { online = now; log('online:', now || 'nobody', Date.now()); }
}, 50);
const { Outbox } = require('../src/outbox');
const said = Outbox.prototype.emit;
Outbox.prototype.emit = function (name, data) {
  if (name === 'sent') log('sent', data.name, data.size, `${data.ms}ms`);
  if (name === 'changed' && data.stage !== this.was) { this.was = data.stage; log('outbox', data.stage, data.message ?? ''); }
  return said.call(this, name, data);
};
