// The panel for files on their way here. Each has its own Cancel.
const panel = document.getElementById('panel');
const rows = new Map(); // xfer -> its row, kept so a button doesn't change under the pointer

const size = (n) => {
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 999.5 && i < 3);
  return `${n < 9.95 && i > 0 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
};
const time = (s) => (s < 8 ? 'a few seconds left' : s < 55 ? `${Math.ceil(s / 5) * 5} s left` : s < 5400 ? `${Math.max(1, Math.round(s / 60))} min left` : `${Math.round(s / 3600)} h left`);

function make(f) {
  const box = document.getElementById('row').content.firstElementChild.cloneNode(true);
  const button = box.querySelector('.stop');
  box.querySelector('strong').textContent = f.name;
  button.ariaLabel = `Cancel ${f.name}`;
  button.onclick = () => { button.disabled = true; flash.call('inbox-cancel', f.xfer); };
  if (f.thumb) box.querySelector('img').src = `data:image/jpeg;base64,${f.thumb}`;
  panel.append(box);
  const row = { box, sub: box.querySelector('span'), fill: box.querySelector('.bar2 i').style };
  rows.set(f.xfer, row);
  return row;
}

function render(files) {
  if (!files.length) { panel.classList.add('out'); return; }
  for (const [xfer, row] of rows) if (!files.some((f) => f.xfer === xfer)) { row.box.remove(); rows.delete(xfer); }
  for (const f of files) {
    const row = rows.get(f.xfer) ?? make(f);
    const about = f.waiting ? `Waiting for ${f.from}` : f.left === null ? `From ${f.from}` : time(f.left);
    row.sub.textContent = `${size(f.got)} of ${size(f.size)} · ${about}`;
    row.fill.transform = `scaleX(${f.size ? f.got / f.size : 1})`;
  }
}

flash.on('inbox', render);
flash.call('inbox').then((files) => { if (files.length) render(files); });
