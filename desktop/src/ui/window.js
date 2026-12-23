const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

const size = (n) => {
  if (n < 1000) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 999.5 && i < 3);
  return `${n < 9.95 && i > 0 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
};
const clock = (t) => {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
};
const seconds = (ms) => (ms < 9950 ? `${Math.max(0.1, ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`);
const ext = (name) => (name.includes('.') ? name.split('.').pop() : 'file').slice(0, 4).toUpperCase();

function row(badge, title, sub, button) {
  const text = el('div', { className: 'text' }, el('strong', { textContent: title }), el('span', { textContent: sub }));
  return el('div', { className: 'row' }, el('span', { className: 'badge', textContent: badge, ariaHidden: 'true' }), text, button);
}
const list = (box, rows, empty) => box.replaceChildren(...(rows.length ? rows : [el('p', { className: 'empty', textContent: empty })]));

for (const edge of ['auto', 'left', 'top', 'right', 'bottom']) {
  const b = el('button', { textContent: edge[0].toUpperCase() + edge.slice(1), onclick: () => flash.call('set', 'edge', edge) });
  b.setAttribute('role', 'radio');
  b.dataset.edge = edge;
  $('edge').append(b);
}

function render(s) {
  const online = s.phones.filter((p) => p.online).map((p) => p.name);
  $('dot').classList.toggle('on', online.length > 0);
  $('status').textContent = s.problem ? 'Something is in the way'
    : online.length ? `Connected to ${online.join(', ')}` : s.address ? 'Ready for your phone' : 'Not on a network';
  $('status-sub').textContent = s.problem ?? (s.linked ? 'Linked directly for a big file. Internet is back when it’s done' : online.length ? 'Hold a file on the phone and carry it off the edge'
    : s.address ? 'Open Flash on a phone that’s on the same Wi‑Fi' : 'Connect this computer to the same Wi‑Fi as your phone');

  $('blocked').hidden = !s.blocked;
  $('drop-sub').textContent = s.canReceive.length === 1 ? `They go to ${s.canReceive[0]}`
    : s.canReceive.length ? 'Then pick the phone' : online.length ? `Update Flash on ${online[0]} to send files to it` : 'They are sent as soon as your phone is connected';
  $('finder-row').hidden = !s.mac;
  $('finder').disabled = s.finder === null;
  $('finder').className = s.finder ? '' : 'primary';
  $('finder').textContent = s.finder ? 'Remove' : 'Add to Finder';
  $('finder-sub').textContent = s.finder === null ? 'Move Flash to your Applications folder first'
    : s.finder ? 'Drag files onto it at the top of any Finder window' : 'Next to AirDrop at the top of every Finder window. Drag files onto it to send them.';
  $('bluetooth-row').hidden = !s.mac;
  $('direct-row').hidden = !s.mac;
  $('direct-sub').textContent = s.direct ? 'When the Wi‑Fi is slow. This Mac has no internet for as long as the file takes'
    : 'Off. Big files always go through your Wi‑Fi, at its speed';
  $('allow-bluetooth').hidden = !(s.bluetooth && s.beacon === 'denied');
  $('bt-sub').textContent = !s.bluetooth ? 'Helps on Wi‑Fi that hides devices from each other' : ({
    on: 'On. Helps on Wi‑Fi that hides devices from each other', denied: 'Turn on Flash under Bluetooth in System Settings',
    unsupported: 'This computer can’t do this',
  }[s.beacon] ?? 'Works while Bluetooth is turned on');

  const last = s.landings[0];
  $('last').hidden = !last;
  if (last) {
    $('last-sub').textContent = `${last.to ? `To ${last.to}` : `From ${last.from}`} · ${size(last.size)} in ${seconds(last.ms)}`;
    // Below half a megabyte the timer says more about rounding than about Wi-Fi.
    $('last-speed').hidden = last.size < 5e5;
    $('last-speed').textContent = `${size(last.size / Math.max(0.001, last.ms / 1000))}/s`;
  }

  if (document.activeElement !== $('name')) $('name').value = s.name;
  $('address').textContent = s.address ?? 'Offline';
  $('folder').textContent = s.saveDir;

  $('code').hidden = !s.canCode;
  $('code').className = s.code ? 'code' : '';
  $('code').textContent = s.code ? `${s.code.slice(0, 3)} ${s.code.slice(3)}` : 'Show code';
  $('code-sub').textContent = s.code ? 'On the phone, tap Enter code and type this. You still click Allow here.'
    : s.canCode ? 'Pair with a six‑digit code instead' : 'Type the address above into the phone';

  for (const b of document.querySelectorAll('.switch')) b.setAttribute('aria-checked', String(!!s[b.dataset.key]));
  for (const b of $('edge').children) b.setAttribute('aria-checked', String(b.dataset.edge === s.edge));
  $('access').hidden = s.screenAccess;
  $('ripple-sub').textContent = s.screenAccess ? 'The wave bends what’s on your screen'
    : 'Needs Screen Recording access. Without it, only the light moves.';
  const place = document.querySelector('[data-key=place]');
  place.disabled = !s.onDesktop;
  $('place-row').hidden = !s.mac;
  $('place-sub').textContent = s.onDesktop ? 'Finder puts the icon where the card stops' : 'Works when files are saved to the Desktop';

  list($('phones'), s.phones.map((p) => row(p.platform === 'ios' ? 'iOS' : 'AND', p.name,
    p.online ? `Paired ${clock(p.pairedAt)} · connected now` : `Paired ${clock(p.pairedAt)} · last seen ${clock(p.lastSeen)}`,
    el('button', { className: 'danger', textContent: 'Forget', ariaLabel: `Forget ${p.name}`, onclick: () => flash.call('forget', p.id) }))),
  'No phones yet. Open Flash on your phone and hold the circle.');
  list($('landings'), s.landings.map((l) => row(ext(l.name), l.name, `${size(l.size)} · ${clock(l.at)} · ${l.to ? `to ${l.to}` : `from ${l.from}`}`,
    el('button', { textContent: 'Show in Finder', ariaLabel: `Show ${l.name} in Finder`, onclick: () => flash.call('reveal', l.xfer) }))),
  'Files you send and receive will be listed here.');
}

for (const b of document.querySelectorAll('.switch')) {
  b.onclick = () => flash.call('set', b.dataset.key, b.getAttribute('aria-checked') !== 'true');
}
$('name').onchange = (e) => flash.call('set', 'name', e.target.value);
$('name').onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };
$('pick').onclick = () => flash.call('pick-folder');
$('code').onclick = () => flash.call('code');
$('access').onclick = () => flash.call('screen-access');
$('preview').onclick = () => flash.call('preview');
$('choose').onclick = () => flash.call('choose-files');
$('finder').onclick = () => flash.call('finder');
$('allow-network').onclick = () => flash.call('network-access');
$('allow-bluetooth').onclick = () => flash.call('bluetooth-access');

// Files can be let go anywhere in the window, not just on the dashed box.
let inside = 0;
const over = (n) => { inside = n; document.body.classList.toggle('over', n > 0); };
addEventListener('dragenter', (e) => { e.preventDefault(); over(inside + 1); });
addEventListener('dragleave', () => over(Math.max(0, inside - 1)));
addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
addEventListener('drop', (e) => {
  e.preventDefault();
  over(0);
  const files = [...e.dataTransfer.files].map(flash.pathOf).filter(Boolean);
  if (files.length) flash.call('send-files', files);
});

flash.on('state', render);
flash.call('state').then(render);
