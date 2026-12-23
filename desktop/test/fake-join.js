// Stands in for `flash-helper join` in tests: says the same words, leaves the Wi-Fi alone.
// FAKE_JOIN=missing or failed makes it go wrong at that point.
const say = (t) => process.stdout.write(`${t}\n`);
const how = process.env.FAKE_JOIN;
let text = '';
let step = 0;
const line = (l) => {
  if (step === 0) {
    JSON.parse(l);
    step = 1;
    setTimeout(() => { if (how === 'missing') { say('missing'); process.exit(1); } say('found'); }, 100);
  } else if (l === 'go') setTimeout(() => { if (how === 'failed') { say('failed'); home(); } else say('joined'); }, 300);
  else if (l === 'leave') home();
};
const home = () => setTimeout(() => { say('home'); process.exit(0); }, 200);
process.stdin.on('data', (d) => { text += d; for (let i; (i = text.indexOf('\n')) >= 0;) { const l = text.slice(0, i); text = text.slice(i + 1); line(l); } });
process.stdin.on('end', home);
