const $ = (id) => document.getElementById(id);
const size = (n) => {
  if (n < 1000) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do { n /= 1000; i++; } while (n >= 999.5 && i < 3);
  return `${n < 9.95 && i > 0 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
};
const seconds = (ms) => (ms < 9950 ? `${Math.max(0.1, ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`);

let leaving = null;
let picture = null;
const leave = (ms) => {
  clearTimeout(leaving);
  leaving = setTimeout(() => {
    if ($('panel').matches(':hover')) return leave(800);
    $('panel').classList.add('out');
    leaving = setTimeout(() => flash.call('outbox-close'), 240);
  }, ms);
};

let drawn = 0;
function render(s) {
  clearTimeout(leaving);
  const phone = s.phone ?? 'your phone';
  const files = s.count === 1 ? s.name : `${s.count} files`;
  $('panel').className = `panel ${s.stage}`;
  const [title, sub] = {
    choose: () => [`Send ${files} to`, 'Pick a phone'],
    waiting: () => (s.old ? ['Update Flash on your phone', 'The version on it can’t receive files yet']
      : ['Waiting for your phone', `Open Flash on it to get ${files}`]),
    packing: () => [`Sending to ${phone}`, `Compressing ${s.name}…`],
    sending: () => [`Sending to ${phone}`, s.count > 1 ? `${s.index} of ${s.count} · ${size(s.got)} of ${size(s.total)}` : `${s.name} · ${size(s.got)} of ${size(s.total)}`],
    done: () => [`Landed on ${phone}`, `${files} · ${size(s.total)} in ${seconds(s.ms)}`],
    failed: () => [s.lost > 1 ? `${s.lost} files didn’t make it` : `${s.name} didn’t make it`, s.message],
  }[s.stage]();
  $('title').textContent = title;
  $('sub').textContent = sub;
  const share = s.stage === 'done' ? 1 : s.total ? s.got / s.total : 0;
  const fill = $('fill').style;
  fill.transition = Math.abs(share - drawn) > 0.02 ? 'transform .16s linear' : 'none'; // gliding all the time is work for a long file
  fill.transform = `scaleX(${share})`;
  drawn = share;
  const over = s.stage === 'done' || s.stage === 'failed';
  $('close').hidden = !over;
  $('stop').hidden = over;
  if (s.thumb !== picture) {
    picture = s.thumb;
    $('thumb').firstElementChild.src = picture ? `data:image/jpeg;base64,${picture}` : '../../build/icon.png';
  }
  $('again').hidden = s.stage !== 'failed';
  $('phones').hidden = s.stage !== 'choose';
  if (s.stage === 'choose') {
    $('phones').replaceChildren(...s.phones.map((p) => Object.assign(document.createElement('button'), {
      textContent: p.name, onclick: () => flash.call('outbox-choose', p.id),
    })));
  }
  if (s.stage === 'done') leave(3000);
}

$('close').onclick = $('stop').onclick = () => flash.call('outbox-cancel');
$('again').onclick = () => flash.call('outbox-retry');
flash.on('outbox', render);
flash.call('outbox').then((s) => (s.stage === 'empty' ? flash.call('outbox-close') : render(s)));
