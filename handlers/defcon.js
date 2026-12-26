// DEFCON from NorthCore OS. When NorthCore goes to DEFCON 3 or stronger it posts
//   bc!defcon <level|off> <unix millis> <bots>
// in Bot Home #bc-comms. <bots> is "staff,frontier", one of them, or "none"
// (whoever ran d!defcon picks). When it includes staff, this bot pauses its
// commands for everyone except the bot owners until NorthCore posts bc!defcon off.
//
// Saved in data/defcon.json so a restart keeps the pause. On startup the last
// bc!defcon in #bc-comms is read again in case one was missed while offline.

const fs = require('fs');
const path = require('path');

const FILE = process.env.NGS_DEFCON_FILE || path.join(__dirname, '..', 'data', 'defcon.json');
const LOCK_AT = 3; // DEFCON 3, 2 and 1 pause Staff Management

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    return { level: null, at: 0 };
  }
}

function save(value) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(value, null, 2));
}

// "3 1767000000000" -> { level: 3, at }, "off 1767..." -> { level: null, at }
function parseDefconLine(text) {
  const [word = '', millis = '', bots = ''] = String(text).trim().split(/\s+/);
  const level = word.toLowerCase() === 'off' ? null : Number(word);
  if (level !== null && !(Number.isInteger(level) && level >= 1 && level <= 6)) return { error: 'the level must be 1-6 or off' };
  const at = Number(millis);
  if (!Number.isSafeInteger(at) || at <= 0) return { error: 'the time is missing' };
  // Lines from before the picker had no bots word: those paused at 3 or stronger.
  const staff = bots ? bots.toLowerCase().split(',').includes('staff') : null;
  return { level, at, staff };
}

// Applies a parsed line unless an equal or newer one was already applied.
function applyDefcon(parsed) {
  const current = load();
  if (parsed.at <= (current.at || 0)) return false;
  save({ level: parsed.level, at: parsed.at, staff: parsed.staff ?? null });
  return true;
}

function pausedLevel() {
  const { level, staff = null } = load();
  if (!level) return null;
  if (staff === null) return level <= LOCK_AT ? level : null;
  return staff ? level : null;
}

module.exports = { parseDefconLine, applyDefcon, pausedLevel, load, FILE, LOCK_AT };
