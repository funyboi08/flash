// Draws everything that happens on the computer's screen while a card is carried
// over: the edge light, the card itself, the ripple and the flash.
//
// Nothing runs while nothing moves. Following the hand is the only thing worked out
// frame by frame; flights and fades are handed to the compositor, and the graphics
// chip is only asked to draw the ripple, for as long as it lasts.
const $ = (id) => document.getElementById(id);
const canvas = $('ripple');
const cardsBox = $('cards');
const glowBox = $('glow');
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const NORMAL = { left: [1, 0], right: [-1, 0], top: [0, 1], bottom: [0, -1] }; // pointing into the screen
const TURN = { left: 0, right: 180, top: 90, bottom: 270 };
const FLIGHT = 720;
const TOUCHDOWN = 480;
const RIPPLE = 1.35; // seconds

// ---------- the ripple ----------

const VERT = 'attribute vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }';
const FRAG = `
precision highp float;
uniform vec2 size, from; uniform float age, power;
uniform sampler2D shot; uniform float hasShot;
const vec3 GOLD = vec3(1., .80, .30), HOT = vec3(1., .96, .82), BLUE = vec3(.36, .38, 1.);
void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec2 d = p - from;
  float r = length(d);
  float front = 1750. * age / (1. + .35 * age), wide = 70. + 190. * age;
  float x = (r - front) / wide;
  float env = exp(-x * x) * power;
  if (env < .003) { gl_FragColor = vec4(0.); return; }
  vec4 o = vec4(0.);
  if (hasShot > .5) {
    vec2 push = d / max(r, 1.) * env * sin(x * 2.6 + 1.2) * 34.;
    vec3 bent = vec3(texture2D(shot, (p - push * .82) / size).r,
                     texture2D(shot, (p - push) / size).g,
                     texture2D(shot, (p - push * 1.2) / size).b);
    float m = smoothstep(.004, .12, env);
    o = vec4(bent * m, m);
  }
  float crest = exp(-pow((r - front) / (wide * .34), 2.)) * power;
  vec3 tint = mix(mix(GOLD, BLUE, smoothstep(-.7, .9, x)), HOT, crest * .6);
  float k = clamp(env * .20 + crest * .26, 0., 1.);
  gl_FragColor = vec4(tint * k, k) + o * (1. - k);
}`;

const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false });
const u = {};
let hasShot = 0;
let rippling = 0;

function startGl() {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(program, s);
  }
  gl.bindAttribLocation(program, 0, 'p');
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  for (const n of ['size', 'from', 'age', 'power', 'shot', 'hasShot']) u[n] = gl.getUniformLocation(program, n);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
  gl.enable(gl.SCISSOR_TEST);
}
if (gl) startGl();
canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
canvas.addEventListener('webglcontextrestored', () => { hasShot = 0; startGl(); });

function ripple(x, y) {
  if (!gl) return;
  const mine = ++rippling;
  const [w, h] = [innerWidth, innerHeight]; // one dot per point: it moves too fast for more to show
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  canvas.hidden = false;
  gl.viewport(0, 0, w, h);
  gl.uniform2f(u.size, w, h);
  gl.uniform2f(u.from, x, y);
  gl.uniform1f(u.hasShot, hasShot);
  let start = null;
  const draw = (now) => {
    if (mine !== rippling) return;
    start ??= now;
    const age = (now - start) / 1000;
    if (age >= RIPPLE) { rippling = 0; canvas.hidden = true; return rest(); }
    // Leave the part of the screen the wave has not reached alone.
    const reach = 1750 * age / (1 + 0.35 * age) + 2.6 * (70 + 190 * age);
    const [left, top] = [Math.max(0, x - reach), Math.max(0, y - reach)];
    const [right, bottom] = [Math.min(w, x + reach), Math.min(h, y + reach)];
    gl.scissor(left, h - bottom, right - left, bottom - top);
    gl.uniform1f(u.age, age);
    gl.uniform1f(u.power, clamp(age / 0.06) * (1 - age / RIPPLE) ** 1.6);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}

// ---------- light ----------

const glow = { edge: 'left', along: 0.5, now: 0, want: 0 };

function paintGlow() {
  glowBox.hidden = glow.now === 0;
  if (glowBox.hidden) return;
  const [x, y] = edgePoint(glow.edge, glow.along);
  glowBox.style.transform = `translate(${x}px, ${y}px) rotate(${TURN[glow.edge]}deg) scale(${0.4 + 0.6 * glow.now})`;
  glowBox.style.opacity = glow.now;
}

let blooming = 0;
function bloom(x = innerWidth / 2, y = innerHeight / 2) {
  const box = $('bloom');
  blooming++;
  box.hidden = false;
  box.style.background = `radial-gradient(circle at ${x}px ${y}px, #fff, rgb(255 255 255 / .6) 75%)`;
  box.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: 620, easing: 'cubic-bezier(.3,.7,.4,1)' })
    .finished.catch(() => {}).then(() => { if (!--blooming) { box.hidden = true; rest(); } });
}

// ---------- cards ----------

const cards = new Map();

function makeCard(e) {
  const wide = e.aspect >= 1;
  const long = Math.min(300, innerHeight * 0.36);
  const w = Math.round(wide ? long : Math.max(150, long * e.aspect));
  const h = Math.round(wide ? Math.max(150, long / e.aspect) : long);
  const box = document.createElement('div');
  box.className = 'card';
  box.style.visibility = 'hidden';
  box.innerHTML = '<div class="frame"><div class="pic"></div><div class="meter"><i></i></div></div><div class="label"></div>';
  Object.assign(box.firstChild.style, { width: `${w}px`, height: `${h}px` });
  const pic = box.querySelector('.pic');
  if (e.thumb) {
    const img = new Image();
    img.src = `data:image/${e.thumb.startsWith('iVBOR') ? 'png' : 'jpeg'};base64,${e.thumb}`;
    pic.append(img);
  } else if (!e.video) {
    const b = document.createElement('b');
    b.textContent = (e.name.includes('.') ? e.name.split('.').pop() : 'FILE').slice(0, 4).toUpperCase();
    pic.append(b);
  }
  if (e.video) pic.append(Object.assign(document.createElement('div'), { className: 'play' }));
  box.querySelector('.label').textContent = e.name;
  cardsBox.append(box);
  return {
    id: e.xfer, box, w: w + 24, h: h + 24, meter: box.querySelector('i'), state: 'carry', edge: null, path: null,
    out: 0, along: 0.5, share: 0, drawn: 0, ripples: e.ripple === true,
  };
}

/** Where a card's centre sits when `out` of it has crossed the edge. */
function place(c, out = c.out, along = c.along) {
  const [nx, ny] = NORMAL[c.edge];
  if (nx) {
    const y = clamp(along * innerHeight, c.h / 2 + 12, innerHeight - c.h / 2 - 12);
    return [nx > 0 ? -c.w / 2 + out * c.w : innerWidth + c.w / 2 - out * c.w, y];
  }
  const x = clamp(along * innerWidth, c.w / 2 + 12, innerWidth - c.w / 2 - 12);
  return [x, ny > 0 ? -c.h / 2 + out * c.h : innerHeight + c.h / 2 - out * c.h];
}

function edgePoint(name, along) {
  const [nx] = NORMAL[name];
  if (nx) return [nx > 0 ? 0 : innerWidth, along * innerHeight];
  return [along * innerWidth, name === 'top' ? 0 : innerHeight];
}

const at = (c, [x, y], turn = 0, scale = 1) => `translate(${x - c.w / 2}px, ${y - c.h / 2}px) rotate(${turn}deg) scale(${scale})`;

function remove(c) {
  c.box.remove();
  if (cards.get(c.id) === c) cards.delete(c.id);
  rest();
}

/**
 * Every change makes macOS put the whole screen together again, which for a long file is the most
 * work of all. So the bar grows a pixel at a time, and glides only when it has some way to go.
 */
function meter(c) {
  const step = c.share - c.drawn;
  if (c.state !== 'down' || (step < 1 / 400 && c.share < 1)) return;
  c.meter.style.transition = step > 0.02 ? '' : 'none';
  c.meter.style.transform = `scaleX(${c.share})`;
  c.drawn = c.share;
}

/** Flies the card in from the edge. It stays where it stops until the file is saved. */
async function drop(c, e) {
  const [nx, ny] = NORMAL[c.edge];
  const from = place(c);
  const room = nx ? innerWidth : innerHeight;
  const size = nx ? c.w : c.h;
  // A gentle flick stops just inside; a hard one sails most of the way across.
  const far = clamp(size / 2 + 36 + room * 0.085 * e.speed, size / 2 + 36, room - size / 2 - 36);
  const start = edgePoint(c.edge, c.along);
  c.spot = nx ? [start[0] + nx * far, from[1]] : [from[0], start[1] + ny * far];
  c.state = 'fly';
  c.box.style.visibility = '';
  glow.want = 0;
  if (c.ripples) ripple(...start);
  c.flight = c.box.animate(
    [{ transform: at(c, from, nx * clamp(e.speed * 1.6, 0, 8)) }, { transform: at(c, c.spot, 0, 0.84) }],
    { duration: FLIGHT, easing: 'cubic-bezier(.17,.89,.32,1)', fill: 'forwards' },
  );
  c.touched = wait(TOUCHDOWN).then(() => {
    if (c.state !== 'fly') return;
    c.state = 'down';
    c.box.classList.add('landed');
    meter(c);
  });
}

async function settle(c, bright) {
  await c.touched;
  if (c.state !== 'down') return;
  c.share = 1;
  meter(c);
  c.box.classList.add('done');
  if (bright) bloom(...c.spot); // on touchdown, not before
  await wait(FLIGHT - TOUCHDOWN + 620);
  if (c.state !== 'down') return;
  c.state = 'gone';
  await c.box.animate(
    [{ transform: at(c, c.spot, 0, 0.84), opacity: 1 }, { transform: at(c, c.spot, 0, 0.24), opacity: 0 }],
    { duration: 300, easing: 'cubic-bezier(.5,0,.9,.5)', fill: 'forwards' },
  ).finished.catch(() => {});
  remove(c);
}

/** The card was pulled back, or something went wrong. */
async function leave(c) {
  if (c.state === 'gone') return;
  const flying = c.state !== 'carry';
  c.state = 'gone';
  glow.want = 0;
  wake();
  if (!c.edge) return remove(c); // it never got near this screen
  const now = getComputedStyle(c.box).transform;
  const to = flying ? `${now} scale(.6)` : at(c, place(c, -0.15));
  await c.box.animate([{ transform: now, opacity: 1 }, { transform: to, opacity: flying ? 0 : 1 }],
    { duration: 260, easing: 'cubic-bezier(.3,0,.6,1)', fill: 'forwards' }).finished.catch(() => {});
  remove(c);
}

// ---------- following the hand ----------

let running = false;
let last = 0;

function wake() {
  if (running) return;
  running = true;
  last = performance.now();
  requestAnimationFrame(tick);
}

function tick(now) {
  const dt = clamp(now - last, 0, 50);
  last = now;
  let moving = false;
  for (const c of cards.values()) {
    if (c.state !== 'carry' || !c.path) continue;
    const p = c.path.step(performance.now(), dt);
    if (!p.rest) moving = true;
    c.out = p.out;
    c.along = p.along;
    c.box.style.visibility = c.out > 0 ? '' : 'hidden';
    c.box.style.transform = at(c, place(c));
    if (c.edge === glow.edge) glow.along = c.along;
  }
  glow.now += (glow.want - glow.now) * (1 - Math.exp(-dt / 80));
  if (Math.abs(glow.want - glow.now) < 0.004) glow.now = glow.want; else moving = true;
  paintGlow();
  if (moving) requestAnimationFrame(tick);
  else { running = false; rest(); }
}

/** Hides the whole layer as soon as there is nothing left on it. */
function rest() {
  if (cards.size || running || rippling || blooming || !$('frame').hidden) return;
  hasShot = 0;
  window.flash.send('overlay-idle');
}

// ---------- events from the main process ----------

const on = window.flash.on;

on('carry', (e) => {
  if (e.phase === 'start') {
    cards.get(e.xfer)?.box.remove();
    cards.set(e.xfer, makeCard(e));
    return;
  }
  if (e.phase === 'cancel' && !e.xfer) { // the phone went away
    for (const c of cards.values()) if (c.state === 'carry') leave(c);
    return;
  }
  const c = cards.get(e.xfer);
  if (!c || c.state !== 'carry') return;
  if (e.phase === 'cancel') return leave(c);
  if (c.edge !== e.edge) { c.edge = e.edge; c.path = new Path(); c.out = 0; c.along = e.along; }
  c.path.add(e, performance.now());
  glow.edge = e.edge;
  glow.want = e.near;
  if (e.phase === 'drop') {
    drop(c, e);
    window.flash.send('overlay-spot', e.xfer, ...c.spot);
  }
  wake();
});

on('progress', (p) => {
  const c = cards.get(p.xfer);
  if (c && p.size) { c.share = p.got / p.size; meter(c); }
});
on('landed', ({ xfer, flash: bright }) => { const c = cards.get(xfer); if (c) settle(c, bright === true); });
on('failed', ({ xfer }) => { const c = cards.get(xfer); if (c) leave(c); });
on('pairing', (yes) => { $('frame').hidden = yes !== true; rest(); });
on('flash', () => bloom());
on('shown', rest); // if the card is already back on the phone, this hides the overlay again

on('screen', async (s) => {
  if (!s || !gl) { hasShot = 0; return; }
  try {
    const image = await createImageBitmap(new Blob([s.data], { type: 'image/jpeg' }));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
    image.close();
    hasShot = 1;
  } catch { hasShot = 0; }
});
