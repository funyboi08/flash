const test = require('node:test');
const assert = require('node:assert/strict');
const { Path } = require('../src/overlay/path');

/** Plays a hand moving across in 1.2 s, with messages held back by up to `late` ms. */
function play(late) {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const hand = (t) => { const p = Math.min(1, t / 1200); return p * p * (3 - 2 * p); };
  const messages = [];
  let held = [];
  let release = 0;
  for (let t = 0; t <= 1210; t += 8.3) {
    held.push(t);
    if (t >= release || t > 1200) { for (const at of held) messages.push({ at: at + 9e6, out: hand(at), along: 0.5, arrive: t + 4 }); held = []; release = t + 8 + late * random(); }
  }
  const path = new Path();
  const shown = [];
  for (let now = 0; now < 1800; now += 16.67) {
    while (messages[0]?.arrive <= now) path.add(messages[0], messages.shift().arrive);
    if (path.points.length) shown.push(path.step(now, 16.67));
  }
  return shown;
}

for (const late of [0, 30, 70, 120]) {
  test(`the card moves evenly when messages are up to ${late} ms late`, () => {
    const shown = play(late);
    const speed = shown.slice(1).map((p, i) => (p.out - shown[i].out) * 324 / 0.01667);
    const middle = speed.slice(12, 60);
    const jump = Math.max(...middle.slice(1).map((v, i) => Math.abs(v - middle[i])));
    assert.ok(jump < 160, `speed jumped by ${jump.toFixed(0)} px/s between two frames`);
    assert.ok(speed.every((v) => v > -1), 'it never goes backwards');
    assert.equal(shown.at(-1).out, 1);
    assert.equal(shown.at(-1).rest, true, 'drawing stops once the hand has stopped');
  });
}

test('it sets off gently again after a rest', () => {
  const path = new Path();
  path.add({ at: 0, out: 0.2, along: 0.5 }, 5);
  for (let now = 10; now < 400; now += 16) path.step(now, 16);
  assert.equal(path.step(410, 16).rest, true);
  path.add({ at: 2000, out: 0.5, along: 0.5 }, 2005);
  const first = path.step(2010, 16);
  assert.ok(first.out < 0.25, `it jumped to ${first.out}`);
});
