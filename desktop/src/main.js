const {
  app, BrowserWindow, Menu, Tray, dialog, ipcMain, nativeImage, powerMonitor, screen, shell, systemPreferences,
  desktopCapturer, powerSaveBlocker,
} = require('electron');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const { FlashServer, createIdentity } = require('./server');
const { Beacon, finder, joinWifi } = require('./helper');
const { Direct } = require('./direct');
const { beaconId } = require('./net');
const { Outbox } = require('./outbox');
const { Inbox } = require('./inbox');
const { openSettings, openIdentity } = require('./settings');
const { setupRows } = require('./setup');
const { kind, glass, appear, dismiss } = require('./glass');

const mac = process.platform === 'darwin';
const asset = (f) => path.join(__dirname, '..', 'build', f);
// Tests put a stand-in here. Bluetooth and Finder's toolbar need a packaged Flash with its reasons and its place in Applications.
const real = app.isPackaged || !!process.env.FLASH_HELPER;
const OPPOSITE = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
const LANDINGS_SHOWN = 12;

let settings, save, flush, server, tray, win, prompt, overlay, outbox, inbox, panel, arriving, beacon, direct;
let answerPair = null;
let codeUntil = 0;
let problem = null;
const spots = new Map(); // xfer -> where its card stopped on screen

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => openWindow());
app.on('activate', () => openWindow());
app.on('window-all-closed', () => {}); // Flash keeps listening from the menu bar
app.on('before-quit', () => { app.quitting = true; flush?.(); outbox?.cancel(); inbox?.stop(); beacon?.stop(); direct?.stop(); server?.stop(); });

// Files dropped on Flash's icon, in Finder's toolbar or the Dock, arrive one by one.
const dropped = [];
let gather = null;
app.on('open-file', (e, file) => {
  e.preventDefault();
  dropped.push(file);
  clearTimeout(gather);
  gather = setTimeout(handOver, 150);
});
function handOver() { if (outbox && dropped.length) outbox.add(dropped.splice(0)); }

const page = (options, file) => {
  const w = new BrowserWindow({
    show: false, ...options,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, additionalArguments: [`--glass=${kind}`], ...options.webPreferences,
    },
  });
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.loadFile(path.join(__dirname, file));
  return w;
};

app.whenReady().then(async () => {
  if (mac) app.dock.hide();
  const opened = openSettings(app.getPath('userData'), { saveDir: app.getPath('downloads') });
  ({ data: settings, save, flush } = opened);
  const identity = await openIdentity(app.getPath('userData'), createIdentity);
  createOverlay();
  startTray();
  server = new FlashServer({ settings, identity, save });
  // Tests put a stand-in here: only a packaged Flash changes this computer's Wi-Fi.
  const joiner = app.isPackaged ? helperFile() : process.env.FLASH_JOIN;
  server.canDirect = () => mac && !!joiner && settings.direct !== 'off';
  direct = new Direct({ server, join: () => joinWifi(joiner), allow: askDirect });
  direct.on('changed', refresh);
  direct.on('said', noteDirect);
  wire(server);
  if (!mac && settings.setup) delete settings.setup;
  if (!settings.setup || settings.setup.wifi) await listen();
  if (opened.firstRun) flush();
  outbox = new Outbox({ server, picture: smallPicture });
  let sending = false;
  outbox.on('changed', (s) => {
    if (sending !== outbox.busy) { sending = outbox.busy; updateTray(); }
    showOutbox(s); 
    if (s.stage === 'sending') stayAwake(); else unask();
  });
  inbox = new Inbox({ server });
  inbox.on('changed', (files, others) => { showInbox(files); if (others) updateTray(); });
  outbox.on('sent', (s) => remember({ xfer: `sent-${s.at}-${s.name}`, ...s }));
  // Only a packaged Flash can say why it wants Bluetooth, and macOS insists on a reason.
  if (!settings.setup || settings.setup.bluetooth) startBeacon();
  powerMonitor.on('resume', () => { for (const ms of [1500, 6000]) setTimeout(() => server.announce(), ms); });
  await checkFinder();
  if (settings.setup?.folder === 'asked') checkFolder();
  refresh();
  const byHand = !app.getLoginItemSettings().wasOpenedAtLogin && !dropped.length;
  if (byHand) openWindow();
  handOver();
  if (iconLost && !settings.setup) await repairIcon(byHand);
  else if (inFinder) await toolbar('add'); // brings the button there up to date
});

/** From here on phones can find this computer. The first time ever, macOS asks whether that's all right. */
let listening = null;
const listen = () => (listening ??= server.start()
  .catch((e) => { problem = `Flash can’t listen on this network: ${e.message}`; }));

function startBeacon() { if (mac && real) beacon ??= new Beacon(helperFile(), refresh); }

function wire(s) {
  s.on('changed', refresh);
  s.on('problem', (m) => { problem = m; refresh(); });
  s.on('pair-request', askToPair);
  s.on('pair-closed', closePrompt);
  s.on('paired', () => { overlaySend('pairing', false); if (settings.flash) overlaySend('flash'); });
  s.on('carry', onCarry);
  s.on('progress', (p) => { overlaySend('progress', p); stayAwake(); });
  s.on('failed', (f) => { spots.delete(f.xfer); overlaySend('failed', f); unask(); });
  s.on('landed', (l) => {
    remember(l);
    overlaySend('landed', { xfer: l.xfer, flash: settings.flash });
    placeIcon(l);
  });
}

/** A Mac left alone goes to sleep after a few minutes, which would cut a big file short. */
let awake = null;
function stayAwake() {
  if (awake !== null) return;
  awake = powerSaveBlocker.start('prevent-app-suspension');
  const check = setInterval(() => {
    if (server.busy) return;
    clearInterval(check);
    powerSaveBlocker.stop(awake);
    awake = null;
  }, 5000);
}

function remember(l) {
  settings.landings = [l, ...settings.landings].slice(0, LANDINGS_SHOWN);
  save();
  refresh();
}

// ---------- the settings window ----------

function openWindow() {
  if (win) { win.show(); win.focus(); return; }
  win = page({
    width: 512, height: 728, minWidth: 460, minHeight: 420, title: 'Flash', transparent: !!kind, resizable: true,
    ...(kind ? {} : { backgroundColor: '#0c0c14' }),
    titleBarStyle: mac ? 'hiddenInset' : 'default', maximizable: false, fullscreenable: false, icon: asset('icon.png'),
  }, settings.setup ? 'ui/welcome.html' : 'ui/window.html');
  glass(win);
  if (mac) app.dock.show();
  win.once('ready-to-show', () => { win.show(); win.focus(); });
  win.on('focus', refresh);
  win.on('closed', () => {
    win = null;
    if (mac) app.dock.hide();
    // Closed half way: Flash should still work. What is left can be done the next time the window opens.
    if (settings.setup && !app.quitting) { listen().then(refresh); startBeacon(); refresh(); }
  });
}

// ---------- the welcome steps on a new computer, see setup.js ----------

let folderOk = null; // null while macOS is asking
let addingToFinder = false;

const canMove = () => app.isPackaged && !app.isInApplicationsFolder();

function setupState() {
  if (!settings.setup) return null;
  const phone = settings.phones[0];
  const rows = setupRows(settings.setup, {
    move: canMove() ? undefined : null,
    folder: folderOk === null ? undefined : folderOk ? 'done' : 'stuck',
    wifi: !server?.port ? undefined : !server.address ? 'offline' : server.blocked ? 'stuck' : 'done',
    bluetooth: !real ? null : !beacon ? undefined : beacon.state === 'denied' ? 'stuck' : beacon.said ? 'done' : server?.address ? undefined : 'offline',
    finder: canMove() || !real ? null : inFinder ? 'done' : addingToFinder ? undefined : 'stuck',
    phone: phone ? 'done' : undefined,
  });
  return { rows, folder: path.basename(settings.saveDir), phone: phone?.name ?? null };
}

/** Looking into the folder is what makes macOS ask about it. Off the main thread, which would stand still until the answer. */
async function checkFolder() {
  folderOk = null;
  refresh();
  folderOk = await fs.promises.readdir(settings.saveDir).then(() => true, () => false);
  refresh();
}

const steps = {
  move: () => { flush(); try { app.moveToApplicationsFolder({ conflictHandler: () => true }); } catch {} },
  folder: checkFolder,
  wifi: async () => { await listen(); await server.announce(); },
  bluetooth: () => startBeacon(),
  finder: async () => {
    addingToFinder = true;
    refresh();
    await changeFinder('add');
    addingToFinder = false;
    // A Finder that has never saved its toolbar can't be helped from here. Show the button, ready to be dragged there.
    if (!inFinder) shell.showItemInFolder(fs.existsSync(button()) ? button() : bundle());
  },
  phone: () => { codeUntil = Date.now() + 120_000; setTimeout(refresh, 120_500); },
};

ipcMain.handle('setup-step', async (_e, id) => {
  if (!settings.setup || !Object.hasOwn(steps, id)) return;
  settings.setup[id] = 'asked';
  save();
  await steps[id]();
  refresh();
});
ipcMain.handle('setup-skip', async (_e, id) => {
  if (!settings.setup || !Object.hasOwn(steps, id)) return;
  settings.setup[id] = 'skipped';
  if (id === 'bluetooth') settings.bluetooth = false; // it can be turned on again in the window
  save();
  if (id === 'wifi') await listen();
  refresh();
});
ipcMain.handle('setup-later', () => win?.close());
ipcMain.handle('setup-done', () => {
  delete settings.setup;
  flush();
  listen().then(refresh);
  startBeacon();
  win?.loadFile(path.join(__dirname, 'ui/window.html'));
});
ipcMain.handle('folder-access', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'));

const screenAccess = () => (mac ? systemPreferences.getMediaAccessStatus('screen') === 'granted' : true);

function snapshot() {
  const code = Date.now() < codeUntil ? server?.code : null;
  return {
    name: settings.name, saveDir: settings.saveDir, discoverable: settings.discoverable, edge: settings.edge,
    ripple: settings.ripple, place: settings.place, flash: settings.flash, mac, problem,
    blocked: !!server?.blocked, bluetooth: settings.bluetooth, beacon: beacon?.state ?? 'off',
    direct: settings.direct !== 'off', linked: !!direct?.linked, finder: inFinder, canReceive: server ? server.receivers().map((p) => p.name) : [],
    onDesktop: settings.saveDir === app.getPath('desktop'),
    screenAccess: screenAccess(),
    address: server?.address && server.port ? `${server.address}:${server.port}` : null,
    canCode: !!server?.code, code, setup: setupState(),
    phones: settings.phones.map(({ id, name, platform, pairedAt, lastSeen }) => (
      { id, name, platform, pairedAt, lastSeen, online: !!server?.online.has(id) })),
    landings: settings.landings.map(({ xfer, name, size, at, from, to, ms }) => ({ xfer, name, size, at, from, to, ms })),
  };
}

function refresh() {
  const open = settings.bluetooth && server?.address && server.port;
  beacon?.show(open ? beaconId({ address: server.address, port: server.port, id: server.identity.id, open: settings.discoverable }) : null);
  if (win && !win.isDestroyed()) win.webContents.send('state', snapshot());
  updateTray();
}

const setters = {
  name: (v) => { const n = String(v).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60); if (n) settings.name = n; },
  discoverable: (v) => { settings.discoverable = v === true; },
  ripple: (v) => { settings.ripple = v === true; },
  place: (v) => { settings.place = v === true; },
  flash: (v) => { settings.flash = v === true; },
  bluetooth: (v) => { settings.bluetooth = v === true; },
  direct: (v) => { settings.direct = v === true ? 'on' : 'off'; }, // the row says what it does, so no need to ask again
  edge: (v) => { if (['auto', 'left', 'top', 'right', 'bottom'].includes(v)) settings.edge = v; },
};

ipcMain.handle('state', () => snapshot());
ipcMain.handle('set', (_e, key, value) => {
  if (Object.hasOwn(setters, key)) { setters[key](value); save(); }
  refresh();
});
ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, {
    defaultPath: settings.saveDir, properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Save here',
  });
  if (!r.canceled && r.filePaths[0]) { settings.saveDir = r.filePaths[0]; save(); }
  refresh();
});
ipcMain.handle('code', () => { codeUntil = Date.now() + 120_000; setTimeout(refresh, 120_500); refresh(); });
ipcMain.handle('forget', (_e, id) => server.forget(String(id)));
ipcMain.handle('reveal', (_e, xfer) => {
  const l = settings.landings.find((x) => x.xfer === xfer);
  if (l) shell.showItemInFolder(l.file);
});
ipcMain.handle('screen-access', async () => {
  // Asking for a picture once makes macOS list Flash under Screen Recording.
  await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {});
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
});
ipcMain.handle('preview', () => preview());

// ---------- sending to the phone ----------

const helperFile = () => (app.isPackaged ? path.join(process.resourcesPath, 'flash-helper') : process.env.FLASH_HELPER ?? asset('flash-helper'));
const bundle = () => process.execPath.replace(/\/Contents\/MacOS\/[^/]+$/, '');
const button = () => path.join(app.getPath('userData'), 'Finder', 'Flash.app'); // stays put when Flash itself is replaced
const toolbar = (action) => finder(helperFile(), action, bundle(), button());
let inFinder = null; // null when Flash can't tell, or isn't installed where Finder could keep it
let iconLost = false; // the icon is there, but belongs to the Flash before an update

async function checkFinder() {
  if (!mac || !real || canMove()) return;
  const status = await toolbar('status');
  inFinder = { there: true, missing: false, lost: false }[status] ?? null;
  iconLost = status === 'lost';
}

/** After an update: the icon the person once put there leads to the new Flash again, in the same place. */
async function repairIcon(ask) {
  if (await toolbar('add') !== 'changed') return;
  await checkFinder();
  refresh();
  if (!ask) return; // it works from the next time Finder starts
  if (win && !win.isVisible()) await new Promise((r) => win.once('show', r));
  await askRestart('Restart Finder to finish the update?', 'The Flash icon in Finder still belongs to the old version. ');
}

async function toggleFinder() {
  if (inFinder === null) return;
  const adding = !inFinder;
  await toolbar(adding ? 'add' : 'remove');
  await askRestart(adding ? 'Restart Finder to show the Flash icon?' : 'Restart Finder to take the icon away?');
}

/** Finder only reads its toolbar when it starts. */
async function askRestart(message, why = '') {
  const question = {
    type: 'question', message,
    detail: `${why}Open Finder windows close and Finder comes straight back. If Finder is copying something, choose Later.`,
    buttons: ['Restart Finder', 'Later'], defaultId: 0, cancelId: 1,
  };
  const { response } = await (win ? dialog.showMessageBox(win, question) : dialog.showMessageBox(question));
  if (response === 0) await restartFinder();
  await checkFinder();
  refresh();
}

const restartFinder = () => (app.isPackaged ? new Promise((r) => execFile('/usr/bin/killall', ['Finder'], () => setTimeout(r, 800))) : null);

/** The same without the second question, for the welcome step that has just explained it. */
async function changeFinder(action) {
  if (await toolbar(action) === 'changed') await restartFinder();
  await checkFinder();
}

/** A square-ish preview, the same one Finder shows, for the panel and the phone's shelf. */
async function smallPicture(file) {
  const image = await nativeImage.createThumbnailFromPath(file, { width: 360, height: 360 });
  return image.isEmpty() ? null : image.toJPEG(76).toString('base64');
}

/** What the helper said while changing the Wi-Fi, for finding out why a direct link didn't work. No names or passwords. */
function noteDirect(line) {
  const file = path.join(app.getPath('userData'), 'direct.log');
  try {
    const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').slice(-8000) : '';
    fs.writeFileSync(file, `${before}${new Date().toISOString()} ${line}\n`);
  } catch {}
}

const PANEL = { choose: (s) => 66 + s.phones.length * 42, failed: () => 124 };

function showOutbox(s) {
  if (s.stage === 'empty') { closePanel(); return; }
  const h = (PANEL[s.stage]?.(s) ?? 84) + 16;
  if (!panel) {
    const box = panel = corner(h, 0, 'ui/send.html');
    box.on('closed', () => { if (panel === box) { panel = null; stack(); } });
    stack();
    return; // it asks for the state itself once it has loaded
  }
  const b = panel.getBounds();
  if (b.height !== h) { panel.setBounds({ ...b, height: h }); stack(); }
  panel.webContents.send('outbox', s);
}

/** On its way out it is no longer the panel: new files get a new one. */
function closePanel() {
  const box = panel;
  panel = null;
  dismiss(box);
  stack();
}

/** A panel in the top right corner, [down] points below the menu bar. */
function corner(h, down, file) {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = 384;
  const box = page({
    width: w, height: h, x: area.x + area.width - w - 8, y: area.y + 6 + down, frame: false, resizable: false, movable: false,
    transparent: true, hasShadow: false, alwaysOnTop: true, acceptFirstMouse: true, skipTaskbar: true, title: 'Flash',
  }, file);
  box.top = area.y + 6;
  box.setAlwaysOnTop(true, 'pop-up-menu');
  box.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  glass(box, { radius: 26, inset: 8 });
  box.once('ready-to-show', () => { if (!box.isDestroyed()) appear(box); });
  return box;
}

// ---------- files on their way here ----------

const ROWS = 4; // more than these wait their turn at the bottom

function showInbox(files) {
  if (!files.length) {
    if (!arriving) return;
    const box = arriving;
    arriving = null; // a new file gets a new panel
    dismiss(box);
    return;
  }
  const h = Math.min(files.length, ROWS) * 84 + 16;
  if (!arriving) { arriving = corner(h, panel ? panel.getBounds().height - 8 : 0, 'ui/get.html'); return; }
  const b = arriving.getBounds();
  if (b.height !== h) arriving.setBounds({ ...b, height: h });
  arriving.webContents.send('inbox', files.slice(0, ROWS));
}

/** Sending and receiving at once: one panel under the other. */
function stack() {
  if (!arriving || arriving.isDestroyed()) return;
  const b = arriving.getBounds();
  const y = arriving.top + (panel ? panel.getBounds().height - 8 : 0);
  if (b.y !== y) arriving.setBounds({ ...b, y });
}

ipcMain.handle('inbox', () => inbox.state().slice(0, ROWS));
ipcMain.handle('inbox-cancel', (_e, xfer) => inbox.cancel(String(xfer)));

async function chooseFiles() {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'openDirectory', 'multiSelections'], buttonLabel: 'Send' });
  if (!r.canceled) outbox.add(r.filePaths);
}

ipcMain.handle('send-files', (_e, files) => {
  if (Array.isArray(files)) outbox.add(files.filter((f) => typeof f === 'string' && path.isAbsolute(f)));
});
ipcMain.handle('choose-files', chooseFiles);
ipcMain.handle('outbox', () => outbox.state());
ipcMain.handle('outbox-cancel', () => outbox.cancel());
ipcMain.handle('outbox-choose', (_e, id) => outbox.choose(String(id)));
ipcMain.handle('outbox-retry', () => outbox.retry());
ipcMain.handle('outbox-close', () => { if (!outbox.busy) closePanel(); });
ipcMain.handle('finder', toggleFinder);
ipcMain.handle('network-access', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork'));
ipcMain.handle('bluetooth-access', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Bluetooth'));

// ---------- Allow / Don't allow ----------

function askToPair(phone, answer) {
  answerDirect?.(false); // someone waiting to connect goes first
  answerPair = answer;
  overlaySend('pairing', true);
  prompt = question(172, 'phone', phone);
  prompt.on('closed', () => { prompt = null; settlePair(false); });
}

/** A small window under the menu bar with two buttons. */
function question(h, channel, data) {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const w = 372;
  const box = page({
    width: w, height: h, x: area.x + area.width - w - 16, y: area.y + 14, frame: false, resizable: false,
    transparent: true, hasShadow: true, alwaysOnTop: true, acceptFirstMouse: true, skipTaskbar: true, title: 'Flash',
  }, 'ui/prompt.html');
  glass(box, { radius: 28, inset: 8 });
  box.setAlwaysOnTop(true, 'pop-up-menu');
  box.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  box.webContents.once('did-finish-load', () => {
    if (box.isDestroyed()) return;
    box.webContents.send(channel, data);
    appear(box);
  });
  return box;
}

let answerDirect = null;

/** Joining the phone's own Wi-Fi takes this Mac off the internet for a while, so the first time is asked. */
function askDirect(_phone, { name, seconds }) {
  if (settings.direct !== 'ask') return Promise.resolve(settings.direct === 'on');
  if (prompt || answerDirect) return Promise.resolve(false);
  return new Promise((ok) => {
    const minutes = Math.round(seconds / 60);
    const long = minutes > 1 ? `about ${minutes} minutes` : 'a while';
    const box = question(214, 'question', {
      title: 'Use a direct link?', yes: 'Use Direct Link', no: 'Not Now',
      text: `“${name.length > 40 ? `${name.slice(0, 36)}…` : name}” would take ${long} on this Wi‑Fi. A direct link to your phone is much faster, but this Mac has no internet until it’s done.`,
    });
    const late = setTimeout(() => answerDirect?.(false), 40_000);
    answerDirect = (yes) => {
      answerDirect = null;
      clearTimeout(late);
      if (yes) { settings.direct = 'on'; save(); refresh(); }
      ok(yes);
      if (!box.isDestroyed()) box.close();
    };
    box.on('closed', () => answerDirect?.(false));
    answerDirect.box = box;
  });
}

/** Nothing is on its way any more, so there is no link to ask about. */
function unask() { if (!server.busy) answerDirect?.(false); }

ipcMain.handle('direct-answer', (e, yes) => { if (answerDirect?.box.webContents === e.sender) answerDirect(yes === true); });

function settlePair(allowed) {
  const answer = answerPair;
  answerPair = null;
  if (!allowed) overlaySend('pairing', false);
  answer?.(allowed);
}

function closePrompt() {
  answerPair = null;
  overlaySend('pairing', false);
  prompt?.close();
}

ipcMain.handle('pair-answer', (e, allowed) => {
  if (!prompt || e.sender !== prompt.webContents) return;
  settlePair(allowed === true);
  prompt?.close();
});

// ---------- the light, the ripple and the flying card ----------

function createOverlay() {
  overlay = page({
    width: 400, height: 300, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false,
    focusable: false, skipTaskbar: true, enableLargerThanScreen: true, roundedCorners: false, title: 'Flash landing',
    webPreferences: { backgroundThrottling: false },
  }, 'overlay/overlay.html');
  overlay.setIgnoreMouseEvents(true);
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  overlay.on('close', (e) => { if (!app.quitting) e.preventDefault(); });
}

let raising = null; // messages waiting for the overlay to be on screen

function overlaySend(channel, data) {
  if (!overlay || overlay.isDestroyed()) return;
  if (raising) { raising.push([channel, data]); return; }
  if (channel === 'flash' || (channel === 'pairing' && data)) showOverlay();
  overlay.webContents.send(channel, data);
}

/** Covers the screen the pointer is on. Done as a card is picked up, so it has its size long before it shows. */
function placeOverlay() {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  overlay.setBounds(display.bounds);
  overlay.display = display;
}

function showOverlay() {
  if (overlay.isVisible()) return;
  placeOverlay();
  overlay.showInactive();
}

ipcMain.on('overlay-idle', () => { if (overlay && !overlay.isDestroyed()) overlay.hide(); });
ipcMain.on('overlay-spot', (_e, xfer, x, y) => {
  const b = overlay.getBounds();
  spots.set(String(xfer), { x: Math.round(b.x + x), y: Math.round(b.y + y) });
});

let picture = Promise.resolve();

function onCarry(e) {
  const edge = e.edge && (settings.edge === 'auto' ? OPPOSITE[e.edge] : settings.edge);
  if (e.phase === 'start') preparePicture();
  if ((e.phase === 'move' && e.near > 0.02) || e.phase === 'drop') raiseOverlay();
  // The switches in Flash's window decide what moves, even when macOS has Reduce
  // Motion on: they are a more specific choice than the system-wide one.
  overlaySend('carry', { ...e, edge, ripple: settings.ripple });
}

/**
 * The ripple bends a picture of the screen. It has to be taken before the card is on
 * it, so that happens as the card is picked up. Never wait for it long enough to notice.
 */
function preparePicture() {
  if (overlay.isVisible() || raising) return;
  placeOverlay();
  const late = new Promise((r) => setTimeout(r, 300, null));
  const taken = settings.ripple && screenAccess() ? Promise.race([takePicture(), late]) : Promise.resolve(null);
  picture = taken.then((p) => { if (!overlay.isDestroyed()) overlay.webContents.send('screen', p); });
}

/** Puts the overlay on screen once a card comes near its edge, not before. */
async function raiseOverlay() {
  if (overlay.isVisible() || raising) return;
  raising = [];
  await picture;
  const held = raising;
  raising = null;
  showOverlay();
  for (const [channel, data] of held) overlaySend(channel, data);
  overlaySend('shown');
}

/** One picture of the screen, kept in memory for the length of one ripple. Never saved. */
async function takePicture() {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  try {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: display.size });
    const shot = (sources.find((s) => s.display_id === String(display.id)) ?? sources[0])?.thumbnail;
    return shot && !shot.isEmpty() ? { data: shot.toJPEG(88) } : null;
  } catch { return null; }
}

const FINDER = `on run argv
  tell application "Finder" to set desktop position of item (item 1 of argv) of desktop to {(item 2 of argv) as integer, (item 3 of argv) as integer}
end run`;

function placeIcon(landing) {
  const spot = spots.get(landing.xfer);
  spots.delete(landing.xfer);
  if (!mac || !spot || !settings.place || path.dirname(landing.file) !== app.getPath('desktop')) return;
  execFile('/usr/bin/osascript', ['-e', FINDER, landing.name, String(spot.x), String(spot.y)], { timeout: 60_000 }, () => {});
}

let previewing = false;
async function preview() {
  if (previewing) return;
  previewing = true;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const xfer = `preview-${Date.now()}`;
  const thumb = nativeImage.createFromPath(asset('icon.png')).resize({ width: 360 }).toPNG().toString('base64');
  onCarry({ phase: 'start', xfer, thumb, name: 'Preview.jpg', size: 4_200_000, aspect: 1, video: false });
  await wait(250);
  for (let i = 0; i <= 45; i++) {
    const p = i / 45;
    const e = p * p * (3 - 2 * p);
    onCarry({ phase: 'move', xfer, at: performance.now(), edge: 'left', near: Math.min(1, e * 1.6), out: Math.max(0, e * 1.5 - 1), along: 0.42 + 0.05 * Math.sin(p * 3) });
    await wait(18);
  }
  onCarry({ phase: 'drop', xfer, at: performance.now(), edge: 'left', along: 0.42, out: 0.5, speed: 3.2 });
  for (const got of [0.2, 0.45, 0.7, 1]) { await wait(120); overlaySend('progress', { xfer, got, size: 1 }); }
  await wait(250);
  spots.delete(xfer);
  overlaySend('landed', { xfer, flash: settings.flash });
  previewing = false;
}

// ---------- menu bar ----------

function startTray() {
  const icon = nativeImage.createFromPath(asset('trayTemplate.png'));
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.on('drop-files', (_e, files) => outbox?.add(files));
  updateTray();
}

function updateTray() {
  if (!tray) return;
  const on = settings.phones.filter((p) => server?.online.has(p.id)).map((p) => p.name);
  const status = on.length ? `Connected to ${on.join(', ')}` : settings.setup && !server?.port ? 'Open Flash to set it up' : server?.address ? 'Waiting for your phone' : 'Not on a network';
  tray.setToolTip(`Flash: ${status}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: status, enabled: false },
    { type: 'separator' },
    { label: 'Open Flash', click: openWindow },
    { label: 'Send Files…', click: chooseFiles },
    ...(inbox?.state() ?? []).map((f) => ({ label: `Cancel Receiving “${f.name.length > 32 ? `${f.name.slice(0, 30)}…` : f.name}”`, click: () => inbox.cancel(f.xfer) })),
    ...(outbox?.busy ? [{ label: 'Cancel Sending', click: () => outbox.cancel() }] : []),
    { label: 'Open Save Folder', click: () => shell.openPath(settings.saveDir) },
    { label: 'Preview Landing', click: () => preview() },
    { type: 'separator' },
    {
      label: 'Open at Login', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }),
    },
    { label: 'Quit Flash', click: () => app.quit() },
  ]));
}
