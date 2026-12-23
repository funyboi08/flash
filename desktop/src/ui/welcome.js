const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

// What each step says: before the click, while macOS is asking, when it said no, and which button there is.
const SAY = {
  move: () => ({ title: 'Move Flash to Applications', todo: 'So it stays on this Mac when the download is thrown away. Flash opens again by itself.', button: 'Move and Reopen', busy: 'Moving…' }),
  folder: (s) => ({
    title: `Save files to ${s.setup.folder}`, todo: `Files from your phone land there. If macOS asks, click Allow. You can pick another folder later.`,
    button: 'Continue', busy: 'Click Allow in the message from macOS.', stuck: `macOS is keeping Flash out of ${s.setup.folder}. Turn on Flash there, or pick another folder.`,
    settings: 'folder-access', other: ['Pick a Folder…', 'pick'],
  }),
  wifi: () => ({
    title: 'Let your phone find this Mac', todo: 'Flash looks for your phone on your Wi‑Fi. macOS asks about devices on your local network: click Allow.',
    button: 'Continue', busy: 'Click Allow in the message from macOS.', stuck: 'Click Allow in the message from macOS. No message? Turn on Flash under Local Network.',
    offline: 'This Mac isn’t on Wi‑Fi. Connect it to the same Wi‑Fi as your phone.', settings: 'network-access',
  }),
  bluetooth: () => ({
    title: 'Find it over Bluetooth too', todo: 'Helps on Wi‑Fi that hides devices from each other, like at a university. macOS asks: click Allow. Files never go over Bluetooth.',
    button: 'Continue', busy: 'Click Allow in the message from macOS.', stuck: 'Bluetooth is off for Flash. Turn it on in Settings, or skip this.', offline: 'Waiting for Wi‑Fi.',
    settings: 'bluetooth-access', skip: 'Skip',
  }),
  finder: () => ({
    title: 'Put the Flash icon in Finder', todo: 'It sits at the top of every Finder window. Drag files onto it to send them to your phone. Finder closes its windows and restarts once.',
    button: 'Add to Finder', busy: 'Adding it…', stuck: 'Finder is showing Flash now. Hold ⌘ and drag it to the top of that window.', again: 'Try Again', skip: 'Skip',
  }),
  phone: (s) => ({
    title: 'Connect your phone', todo: 'Open Flash on your phone, on the same Wi‑Fi. Press and hold the white circle, then click Allow at the top right of this screen.',
    skip: 'Later', code: s.canCode && (s.code ?? true),
  }),
};

const DONE = { folder: 'Files land there', wifi: 'Your phone can find this Mac', bluetooth: 'Ready', finder: 'At the top of every Finder window' };

function step(row, n, s) {
  const say = SAY[row.id](s);
  const text = el('div', { className: 'text' }, el('strong', { textContent: say.title }));
  const li = el('li', { className: `${row.is}${row.current ? ' current' : ''}` },
    el('span', { className: 'mark', textContent: row.is === 'done' ? '✓' : row.is === 'skipped' ? '–' : row.is === 'busy' && row.id !== 'phone' ? '' : n }), text);
  if (row.id === 'phone' && row.is === 'busy') li.classList.replace('busy', 'todo'); // it only asked for a code
  if (row.is === 'done') text.append(el('span', { textContent: row.id === 'phone' ? `Connected to ${s.setup.phone}` : DONE[row.id] ?? '' }));
  if (row.is === 'skipped') text.append(el('span', { textContent: 'Skipped. It’s in Flash’s window whenever you want it.' }));
  if (!row.current) return li;

  li.setAttribute('aria-current', 'step');
  text.append(el('span', { textContent: say[row.is] ?? say.todo }));
  const does = el('div', { className: 'does' });
  const add = (label, run, className = '') => does.append(el('button', { textContent: label, className, onclick: run }));
  const go = () => flash.call('setup-step', row.id);
  if (row.is === 'todo' && say.button) add(say.button, go, 'primary');
  if (row.is === 'stuck' && say.again) add(say.again, go, 'primary');
  if (row.is === 'stuck' && say.settings) add('Open Settings', () => flash.call(say.settings), 'primary');
  if (row.is === 'stuck' && say.other) add(say.other[0], async () => { await flash.call('pick-folder'); go(); });
  if (row.is === 'stuck' && row.id === 'folder') add('Check Again', go);
  if (typeof say.code === 'string') does.append(el('span', { className: 'code', textContent: `${say.code.slice(0, 3)} ${say.code.slice(3)}` }), el('span', { textContent: 'On the phone, tap Enter code and type this.' }));
  else if (say.code) add('Phone Can’t Find It?', go);
  const skip = say.skip ?? (['stuck', 'offline'].includes(row.is) ? 'Skip' : null);
  if (skip) add(skip, () => flash.call('setup-skip', row.id), 'quiet');
  if (does.children.length) text.append(does);
  return li;
}

let shown = '';
function render(s) {
  if (!s.setup) return;
  const { rows } = s.setup;
  const ready = !rows.some((r) => r.current);
  const now = JSON.stringify([s.setup, s.code, s.canCode]);
  if (now === shown) return; // a button being clicked must not be swapped for a new one
  shown = now;
  $('steps').replaceChildren(...rows.map((r, i) => step(r, i + 1, s)));
  $('steps').hidden = ready;
  $('ready').hidden = !ready;
  $('title').textContent = ready ? 'You’re ready' : 'Welcome to Flash';
  $('intro').textContent = !ready ? 'Send files between your phone and this Mac. Set it up once, in about a minute.'
    : s.setup.phone ? `Connected to ${s.setup.phone}. Next time they find each other by themselves.` : 'Whenever you want, open Flash on your phone and hold the white circle.';
  const icon = rows.find((r) => r.id === 'finder')?.is === 'done';
  $('how').textContent = icon ? 'Drag files onto the Flash icon at the top of any Finder window.' : 'Drag files onto the Flash icon in the menu bar, or into Flash’s window.';
  $('done').textContent = ready ? 'Start Using Flash' : 'Finish Later';
  $('done').className = ready ? 'primary' : 'quiet';
}
$('done').onclick = () => flash.call($('ready').hidden ? 'setup-later' : 'setup-done');

flash.on('state', render);
flash.call('state').then(render);
