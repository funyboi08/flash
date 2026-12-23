// The path of the hand carrying a card. Wi-Fi delivers the phone's messages in clumps,
// so the path is played back a few hundredths of a second late, at the pace it was drawn.
const FRAME = 22; // a message can miss one frame and still be in time for the next
const PAUSE = 90; // no news for this long means the hand has stopped

class Path {
  constructor() {
    this.points = []; this.shown = null; this.clock = null;
    this.quick = Infinity; this.lag = 0; this.still = 0;
  }

  /** @param at when the phone sent it, on the phone's own clock. Older phones don't say. */
  add({ at, out, along }, now) {
    at ??= now;
    // The quickest trip so far is the difference between the two clocks. Anything on top is lateness.
    this.quick = Math.min(this.quick, now - at);
    this.lag = Math.min(150, Math.max(this.lag - 0.1, now - at - this.quick + FRAME, 34));
    const last = this.points.at(-1);
    if (last && at <= last.at) return;
    if (this.clock === null && last && at - last.at > 32) this.points = [{ ...last, at: at - 16 }]; // setting off after a rest
    this.points.push({ at, out, along });
  }

  /** Where the card is now. `rest` is true once it has caught up with the hand. */
  step(now, dt) {
    const due = now - this.quick - this.lag;
    if (this.clock === null || Math.abs(due - this.clock) > 400) this.clock = due;
    else this.clock += dt * Math.min(1.5, Math.max(0.6, 1 + (due - this.clock) / 150));
    while (this.points.length > 1 && this.points[1].at <= this.clock) this.points.shift();
    const [a, b] = this.points;
    const k = b ? Math.min(1, Math.max(0, (this.clock - a.at) / (b.at - a.at))) : 0;
    const want = { out: a.out + ((b ?? a).out - a.out) * k, along: a.along + ((b ?? a).along - a.along) * k };
    this.shown ??= want;
    const ease = 1 - Math.exp(-dt / 22); // rounds off whatever unevenness is left
    for (const key of ['out', 'along']) this.shown[key] += (want[key] - this.shown[key]) * ease;

    this.still = b ? 0 : this.still + dt;
    const rest = this.still > PAUSE && Math.abs(want.out - this.shown.out) < 0.001 && Math.abs(want.along - this.shown.along) < 0.0005;
    if (rest) { this.clock = null; this.shown = { ...want }; }
    return { ...this.shown, rest };
  }
}
if (typeof module === 'object') module.exports = { Path };
