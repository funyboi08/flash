// Renders design/icon.html into every icon file both apps need.
// Run with: cd desktop && npm run icon
const { app, BrowserWindow, nativeImage } = require('electron');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'desktop', 'build');
const res = path.join(root, 'android', 'app', 'src', 'main', 'res');

async function shot(file, query, size) {
  const win = new BrowserWindow({
    width: size, height: size, show: false, frame: false, transparent: true,
    webPreferences: { offscreen: { deviceScaleFactor: 1 } },
  });
  await win.loadFile(path.join(__dirname, file), { query });
  await new Promise((r) => setTimeout(r, 400));
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size });
  win.destroy();
  return image;
}

const write = (file, buffer) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buffer);
};
const scaled = (image, px) => image.resize({ width: px, height: px, quality: 'best' }).toPNG();

app.dock?.hide();
app.on('window-all-closed', () => {}); // more layers to render after each window closes
app.whenReady().then(async () => {
  const mac = await shot('icon.html', { layer: 'mac' }, 1024);
  write(path.join(out, 'icon.png'), scaled(mac, 1024));

  const set = path.join(out, 'icon.iconset');
  for (const s of [16, 32, 128, 256, 512]) {
    write(path.join(set, `icon_${s}x${s}.png`), scaled(mac, s));
    write(path.join(set, `icon_${s}x${s}@2x.png`), scaled(mac, s * 2));
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(out, 'icon.icns')]);
  fs.rmSync(set, { recursive: true });

  const full = await shot('icon.html', { layer: 'full' }, 1024);
  write(path.join(root, 'design', 'flash-icon.png'), scaled(full, 1024));

  const bg = await shot('icon.html', { layer: 'bg' }, 1024);
  const fg = await shot('icon.html', { layer: 'fg' }, 1024);
  for (const [name, px] of [['mdpi', 108], ['hdpi', 162], ['xhdpi', 216], ['xxhdpi', 324], ['xxxhdpi', 432]]) {
    write(path.join(res, `mipmap-${name}`, 'ic_launcher_background.png'), scaled(bg, px));
    write(path.join(res, `mipmap-${name}`, 'ic_launcher_foreground.png'), scaled(fg, px));
  }

  // One icon file for the button in Finder, with a second one for dark windows inside it. macOS picks.
  const parts = [];
  for (const mode of ['light', 'dark']) {
    const button = await shot('finder.html', { mode }, 1024);
    for (const s of [16, 32, 128, 256]) {
      write(path.join(set, `icon_${s}x${s}.png`), scaled(button, s));
      write(path.join(set, `icon_${s}x${s}@2x.png`), scaled(button, s * 2));
    }
    execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(out, 'finder.icns')]);
    fs.rmSync(set, { recursive: true });
    parts.push(fs.readFileSync(path.join(out, 'finder.icns')).subarray(8));
  }
  const head = (tag, length) => { const b = Buffer.alloc(8); Buffer.from(tag, 'latin1').copy(b); b.writeUInt32BE(length + 8, 4); return b; };
  const dark = Buffer.concat([head('\xfd\xd9\x2f\xa8', parts[1].length), parts[1]]);
  write(path.join(out, 'finder.icns'), Buffer.concat([head('icns', parts[0].length + dark.length), parts[0], dark]));

  const tray = await shot('tray.html', {}, 1024);
  write(path.join(out, 'trayTemplate.png'), scaled(tray, 18));
  write(path.join(out, 'trayTemplate@2x.png'), scaled(tray, 36));
  console.log('icons written', nativeImage.createFromPath(path.join(out, 'icon.png')).getSize());
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
