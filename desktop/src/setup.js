// The welcome steps on a new computer. Nothing that makes macOS ask a question happens before
// the person has read what it is for and clicked. Older installs never see any of this.
const ORDER = ['move', 'folder', 'wifi', 'bluetooth', 'finder', 'phone'];

/**
 * [taken] says what was clicked before: { wifi: 'asked', finder: 'skipped' }. [now] says how things stand:
 * each step is 'done', 'busy' (macOS is asking), 'stuck' (it said no), 'offline', or null when it doesn't apply here.
 */
function setupRows(taken, now) {
  let found = false;
  return ORDER.filter((id) => now[id] !== null).map((id) => {
    const is = now[id] === 'done' ? 'done' : taken[id] === 'skipped' ? 'skipped' : taken[id] ? now[id] ?? 'busy' : 'todo';
    const current = !found && is !== 'done' && is !== 'skipped';
    found ||= current;
    return { id, is, current };
  });
}

module.exports = { ORDER, setupRows };
