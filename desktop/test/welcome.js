// Goes through the welcome steps like a new person would, with stand-ins for macOS, and saves pictures.
// Run: npx electron test/welcome.js <output folder>
const { app, BrowserWindow, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { photograph } = require('./stage');

const out = process.argv.at(-1);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-welcome-'));
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(path.join(home, 'Downloads'));
app.setPath('userData', path.join(home, 'data'));
app.setPath('downloads', path.join(home, 'Downloads'));
const calls = path.join(home, 'calls.txt');
process.env.FLASH_HELPER = path.join(home, 'helper');
fs.writeFileSync(process.env.FLASH_HELPER, `#!/bin/sh
echo "$1 $2" >> "${calls}"
if [ "$1" = finder ]; then
  if [ "$2" = add ]; then [ -e "${home}/never" ] && { echo unknown; exit 3; }; touch "${home}/icon"; echo changed
  elif [ -e "${home}/icon" ]; then echo there; else echo missing; fi; exit; fi
sleep 1; cat "${home}/bluetooth"; while read l; do :; done
`, { mode: 0o755 });
fs.writeFileSync(path.join(home, 'bluetooth'), 'on\n');
const net = require('../src/net');
net.PORT = 0; net.DISCOVERY_PORT = 0;
const { FlashServer } = require('../src/server');
let server;
const begin = FlashServer.prototype.start;
FlashServer.prototype.start = function () { server = this; return begin.call(this); };
let looked = 0; let allowFolder;
const readdir = fs.promises.readdir;
fs.promises.readdir = async (dir, ...a) => {
  if (dir !== path.join(home, 'Downloads')) return readdir(dir, ...a);
  looked++;
  if (await new Promise((r) => { allowFolder = r; })) return [];
  throw Object.assign(new Error('no'), { code: 'EPERM' });
};
const opened = [];
shell.openExternal = async (u) => { opened.push(u); };
shell.showItemInFolder = (f) => { opened.push(`show ${path.basename(f)}`); };
require('../src/main.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const find = (t) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(t));
const errors = [];
app.on('web-contents-created', (_e, c) => c.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') errors.push(e.message); }));
const check = (ok, what) => { if (!ok) throw new Error(what); console.log('ok ', what); };

app.whenReady().then(async () => {
  try {
    await wait(1800);
    const win = find('welcome.html');
    check(win, 'a new computer sees the welcome window');
    const page = (code) => win.webContents.executeJavaScript(code, true);
    const now = () => page("document.querySelector('li.current')?.className.split(' ')[0] + ' ' + (document.querySelector('li.current strong')?.textContent ?? 'none')");
    const click = async (label) => { if (!await page(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)}); b?.click(); return !!b; })()`)) throw new Error(`no button "${label}"`); await wait(350); };
    const shot = async (n) => process.env.FLASH_BACK ? photograph(win, path.join(out, `w${n}.png`)) : fs.writeFileSync(path.join(out, `w${n}.png`), (await win.webContents.capturePage()).toPNG());
    const helped = () => (fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '');
    check(!server && !looked && !/beacon|add/.test(helped()), 'nothing has made macOS ask anything yet');
    await shot('1-start');

    await click('Continue');
    check(/^busy Save/.test(await now()) && looked === 1 && !server, 'the folder is asked about, and nothing else');
    allowFolder(false); await wait(300);
    check(/^stuck Save/.test(await now()), 'a no is explained');
    await shot('2-folder-no');
    await click('Open Settings'); check(/FilesAndFolders/.test(opened.at(-1)), 'and leads to the right place in Settings');
    await click('Check Again'); allowFolder(true); await wait(300);
    check(/^todo Let your phone/.test(await now()), 'a yes moves on by itself');
    await shot('3-wifi');

    const announce = FlashServer.prototype.announce;
    FlashServer.prototype.announce = async function () { this.blocked = true; this.emit('changed'); };
    await click('Continue'); await wait(300);
    check(server.port && /^stuck Let your phone/.test(await now()), 'the Wi-Fi step waits for Allow');
    await shot('4-wifi-asking');
    FlashServer.prototype.announce = announce;
    server.blocked = false; server.emit('changed'); await wait(300);
    check(/^todo Find it over Bluetooth/.test(await now()) && !/beacon/.test(helped()), 'then Bluetooth, not before');
    await shot('5-bluetooth');
    await click('Continue');
    check(/^busy Find it over/.test(await now()), 'Bluetooth waits for its answer');
    await wait(1300);
    check(/^todo Put the Flash icon/.test(await now()) && !/finder add/.test(helped()), 'Finder is not touched before the click');
    await shot('6-finder');
    fs.writeFileSync(path.join(home, 'never'), '');
    await click('Add to Finder'); await wait(500);
    check(/^stuck Put/.test(await now()) && /^show /.test(opened.at(-1)), 'a Finder that can’t be changed gets the way by hand');
    await shot('7-finder-by-hand');
    fs.rmSync(path.join(home, 'never'));
    await click('Try Again'); await wait(500);
    check(/Connect your phone/.test(await now()) && fs.existsSync(path.join(home, 'icon')), 'the icon is in Finder');
    await shot('8-phone');
    if (server.code) { await click('Phone Can’t Find It?'); check(/\d{3} \d{3}/.test(await page('document.body.innerText')), 'a code for a phone that can’t find it'); await shot('9-code'); }

    const c = await new Promise((ok) => { const s = tls.connect({ host: '127.0.0.1', port: server.port, rejectUnauthorized: false }, () => ok(s)); s.on('data', () => {}); s.on('error', () => {}); });
    const say = (m) => c.write(`${JSON.stringify(m)}\n`);
    say({ t: 'hello', v: 1, phone: { id: 'welcome-phone', name: 'OnePlus Nord 5', platform: 'android' }, can: ['get'] }); say({ t: 'pair' });
    await wait(1200);
    await find('prompt.html').webContents.executeJavaScript("document.getElementById('yes').click()", true);
    await wait(800);
    check(await page("document.getElementById('title').textContent") === 'You’re ready', 'Allow finishes the setup');
    await shot('10-ready');
    await click('Start Using Flash'); await wait(700);
    check(find('window.html') && !find('welcome.html'), 'and the usual window follows');
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'data', 'settings.json'), 'utf8'));
    check(!saved.setup && saved.phones.length === 1, 'it will not come back');
    console.log('WELCOME OK');
  } catch (e) { console.log('WELCOME FAILED', e.message); }
  if (errors.length) console.log('PAGE ERRORS', errors);
  fs.rmSync(home, { recursive: true, force: true });
  app.exit(0);
});
setTimeout(() => { console.log('WELCOME TIMEOUT'); app.exit(1); }, 50_000);
