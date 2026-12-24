// macOS's own Liquid Glass under Flash's windows, see native/glass.mm. Without it (another system, or a copy
// that wasn't built completely) the windows are simply dark, which is what the pages look like by themselves.
const path = require('path');
const { app } = require('electron');

let native = null;
if (process.platform === 'darwin') {
  const file = 'flash-glass.node';
  try { native = require(app.isPackaged ? path.join(process.resourcesPath, file) : path.join(__dirname, '../build', file)); } catch {}
}
const blur = !!process.env.FLASH_BLUR || parseInt(process.getSystemVersion(), 10) < 26;
/** What the pages are told: 'glass', 'blur' on an older macOS, or nothing. */
const kind = native ? (blur ? 'blur' : 'glass') : '';
const TINT = [0.035, 0.035, 0.11, 0.78]; // enough for light text above a white page

/** Turns the window's background into glass, [inset] points inside its edges. */
function glass(w, { radius = 0, inset = 0 } = {}) {
  if (native) native.glass(w.getNativeWindowHandle(), { radius, inset, tint: TINT, blur: blur ? 1 : 0 });
}

/** Shows a small window without taking the keyboard, coming up softly. */
function appear(w) {
  if (native) native.fade(w.getNativeWindowHandle(), 0, 1, 0.22);
  w.showInactive();
}

const LEAVE = 200;
/** Fades a small window out and closes it. */
function dismiss(w) {
  if (!w || w.isDestroyed() || w.leaving) return;
  if (!native) { w.close(); return; }
  w.leaving = true;
  native.fade(w.getNativeWindowHandle(), 1, 0, LEAVE / 1000);
  setTimeout(() => { if (!w.isDestroyed()) w.close(); }, LEAVE + 20);
}

module.exports = { kind, glass, appear, dismiss };
