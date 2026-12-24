// Pictures of Flash's windows as they really look. The glass is made by macOS and isn't part of the page, so this
// photographs the screen, with a background of its own behind the window: nothing of the desktop gets into a picture.
const { BrowserWindow } = require('electron');
const { execFile } = require('child_process');

const BACKS = {
  colour: 'radial-gradient(60% 45% at 18% 22%, #ffb35c, transparent), radial-gradient(55% 50% at 85% 18%, #ff5d8f, transparent), radial-gradient(70% 55% at 75% 82%, #19c7d6, transparent), radial-gradient(60% 55% at 12% 88%, #5b4bff, transparent), #3a2a9c',
  white: '#fff',
  dark: '#101014',
};
const MARGIN = 28;
let back;

async function photograph(w, file, kind = process.env.FLASH_BACK ?? 'colour') {
  const b = w.getBounds();
  const area = { x: b.x - MARGIN, y: b.y - MARGIN, width: b.width + MARGIN * 2, height: b.height + MARGIN * 2 };
  if (!back) {
    back = new BrowserWindow({ ...area, frame: false, hasShadow: false, focusable: false, show: false, roundedCorners: false, enableLargerThanScreen: true, title: 'stage' });
    back.setIgnoreMouseEvents(true);
    await back.loadURL(`data:text/html,${encodeURIComponent(`<body style="margin:0;height:100vh;background:${BACKS[kind]}">`)}`);
  }
  const usual = w.isAlwaysOnTop();
  back.setBounds(area);
  back.setAlwaysOnTop(true, 'pop-up-menu');
  back.showInactive();
  w.setAlwaysOnTop(true, 'pop-up-menu');
  w.moveTop();
  await new Promise((r) => setTimeout(r, 450));
  await new Promise((ok, no) => execFile('/usr/sbin/screencapture', ['-x', `-R${area.x},${area.y},${area.width},${area.height}`, file], (e) => (e ? no(e) : ok())));
  back.hide();
  if (!usual) w.setAlwaysOnTop(false);
}

module.exports = { photograph };
