// A direct Wi-Fi link to the phone, for big files when the shared Wi-Fi is slow. Through a
// router every byte crosses the air twice, and at the weaker device's pace.
//
// The phone notices that a file will take long and asks. On a yes it opens a Wi-Fi of its own,
// says its name and one-time password over the encrypted link, and this computer joins it:
//   phone {"t":"direct","want":true,"name","seconds"}   here {"t":"direct","go":"ready"|"no"}
//   phone {"t":"direct","ssid","pass","ip"}              here {"t":"direct","go":"leaving"|"no"}
//   phone {"t":"direct","go":"done"}
// Files continue where they were once the phone has found this computer again. Whatever goes
// wrong, native/helper.swift brings this computer back to the Wi-Fi it was on.
// No Electron in here, so tests can run it directly.
const { EventEmitter } = require('events');

const SSID = /^DIRECT-[\w-]{2,25}$/; // what phones call such a link, so nobody can name just any Wi-Fi
const PASS = /^[A-Za-z0-9]{16,63}$/;
const IP = /^\d{1,3}(\.\d{1,3}){3}$/;

class Direct extends EventEmitter {
  /**
   * @param join  starts the helper that changes the Wi-Fi
   * @param allow asks the person, or knows their answer already: (phone, {name, seconds}) => Promise<boolean>
   */
  constructor({ server, join, allow, patience = 25_000 }) {
    super();
    Object.assign(this, { server, join, allow, patience, trip: null, asking: false, expected: null });
    server.on('direct', (phone, m) => this.message(phone, m));
  }

  get linked() { return this.trip?.joined === true; }

  async message(phone, m) {
    const answer = (go) => this.server.tell(phone.id, { t: 'direct', go });
    if (m.want === true) {
      if (this.trip || this.asking) return answer('no');
      this.asking = true;
      const about = { name: String(m.name ?? '').slice(0, 200), seconds: Math.max(0, Number(m.seconds) || 0) };
      const yes = await this.allow(phone, about).catch(() => false);
      this.asking = false;
      this.expected = yes ? phone.id : null;
      return answer(yes ? 'ready' : 'no');
    }
    if (m.go === 'done') { if (this.trip?.phone === phone.id) this.leave(); return; }
    if (m.ssid === undefined) return;
    if (this.trip || this.expected !== phone.id || !SSID.test(m.ssid) || !PASS.test(m.pass) || !IP.test(m.ip)) return answer('no');
    this.expected = null;
    this.start(phone.id, { ssid: m.ssid, pass: m.pass, ip: m.ip });
  }

  start(phone, link) {
    const child = this.join();
    const trip = { phone, child, joined: false, timer: null };
    this.trip = trip;
    child.stdin.on('error', () => {});
    child.stdin.write(`${JSON.stringify(link)}\n`); // not on its command line, where other programs could read it
    let text = '';
    child.stdout.on('data', (d) => {
      text += d;
      for (let i; (i = text.indexOf('\n')) >= 0; text = text.slice(i + 1)) {
        this.emit('said', text.slice(0, i));
        this.heard(trip, text.slice(0, i).split(' ')[0]);
      }
    });
    child.on('error', () => this.ended(trip));
    child.on('exit', () => this.ended(trip));
  }

  heard(trip, word) {
    if (word === 'found') {
      // The phone hangs up when it hears this, so nothing is lost in a connection that is about to go dead.
      this.server.tell(trip.phone, { t: 'direct', go: 'leaving' });
      const since = Date.now();
      trip.timer = setInterval(() => {
        if (this.server.online.has(trip.phone) && Date.now() - since < 700) return;
        clearInterval(trip.timer);
        // If the join takes a second try, macOS returns to the old Wi-Fi for a moment. A phone that saw this
        // computer there would think it had given up and take its own Wi-Fi away.
        this.server.away = true;
        trip.child.stdin.write('go\n');
      }, 50);
    } else if (word === 'joined') {
      trip.joined = true;
      this.server.away = false;
      this.arrived();
      let seen = Date.now();
      trip.timer = setInterval(() => {
        if (this.server.online.has(trip.phone)) seen = Date.now();
        else if (Date.now() - seen > this.patience) this.leave();
      }, 1000);
      this.emit('changed');
    } else if (word === 'missing' || word === 'failed') {
      this.server.away = false;
      this.server.tell(trip.phone, { t: 'direct', go: 'no' });
      this.arrived();
    }
  }

  /** This computer is on another Wi-Fi now. Says so a few times: the first may come before the phone listens. */
  arrived() {
    this.server.dropStale();
    this.server.look();
    for (const ms of [0, 600, 1500, 3000, 6000]) setTimeout(() => this.server.announce(), ms).unref();
  }

  ended(trip) {
    clearInterval(trip.timer);
    if (this.trip !== trip) return;
    this.trip = null;
    this.server.away = false;
    this.arrived();
    this.emit('changed');
  }

  /** Back to the Wi-Fi this computer was on. */
  leave() { this.trip?.child.stdin.write('leave\n'); }

  /** Flash is closing. The helper sees that and brings the Wi-Fi back on its own. */
  stop() { this.trip?.child.stdin.end(); }
}

module.exports = { Direct };
