// vault.js
// Which server NorthCore OS (the ticket bot) is running in, so this bot follows
// the same Main / Vault emergency switch.
//
// NorthCore posts, in #bc-comms in Beanz can o' beanz Bot Home (a server that is
// not touched when Main is taken over):
//
//   bc!vault <mode> <Main guild ID> <Vault guild ID> <unix millis>
//
// on every switch and every time it starts, so a restart or a missed message
// heals itself. handlers/botcomms.js checks who sent it and where; this file only
// reads the line, keeps the state and answers questions about it.
//
//   main    normal running. Everything works as before.
//   test    d!launch test: a practice run. Nothing is blocked and Main stays main.
//   launch  d!launch: Main is treated as compromised. The Vault becomes "main" for
//           every main-server setting, every command and button from the
//           original Main is refused, and nothing in Main is trusted for
//           permissions any more (see settings.js and permissions.js).
//
// Kept in data/vault-state.json (gitignored), written to a temp file and renamed
// so a crash mid-write can never leave half a file. A file that will not parse is
// set aside, not silently replaced, and the bot carries on in normal mode.

const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.NGS_DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'vault-state.json');

const MODES = ['main', 'test', 'launch'];
const SNOWFLAKE = /^\d{17,20}$/;

const DETACHED_MESSAGE = '🔒 NorthGate Studios security protocol is active. This bot has been detached from this server and is currently operating in secure vault mode.';

const normal = () => ({ mode: 'main', mainGuildId: null, vaultGuildId: null, at: 0 });

let state = null;

function isValid(s) {
  return !!s && MODES.includes(s.mode) && SNOWFLAKE.test(String(s.mainGuildId))
    && SNOWFLAKE.test(String(s.vaultGuildId)) && Number.isSafeInteger(s.at) && s.at > 0;
}

function load() {
  if (state) return state;
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (isValid(raw)) {
      state = { mode: raw.mode, mainGuildId: raw.mainGuildId, vaultGuildId: raw.vaultGuildId, at: raw.at };
    } else {
      console.error('[vault] vault-state.json is not a valid state, running in normal mode until NorthCore OS sends bc!vault.');
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      const aside = `${FILE}.broken-${Date.now()}`;
      try { fs.renameSync(FILE, aside); } catch {}
      console.error(`[vault] could not read vault-state.json (${err.message}), set it aside as ${path.basename(aside)}.`);
    }
  }
  if (!state) state = normal();
  return state;
}

function save(next) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
  fs.renameSync(tmp, FILE);
}

// "<mode> <Main ID> <Vault ID> <unix millis>" -> the state, or { error }.
function parseVaultLine(text) {
  const parts = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  const usage = 'send it as bc!vault <main|test|launch> <Main guild ID> <Vault guild ID> <unix millis>';
  if (parts.length !== 4) return { error: `it needs a mode, two server IDs and a time (${usage})` };
  const [rawMode, mainGuildId, vaultGuildId, rawAt] = parts;
  const mode = rawMode.toLowerCase();
  if (!MODES.includes(mode)) return { error: `"${rawMode.slice(0, 20)}" is not a mode (${usage})` };
  if (!SNOWFLAKE.test(mainGuildId) || !SNOWFLAKE.test(vaultGuildId)) return { error: `the server IDs are not Discord IDs (${usage})` };
  if (mainGuildId === vaultGuildId) return { error: 'Main and the Vault cannot be the same server' };
  const at = Number(rawAt);
  if (!/^\d{1,16}$/.test(rawAt) || !Number.isSafeInteger(at) || at <= 0) return { error: `"${rawAt.slice(0, 20)}" is not a time in milliseconds (${usage})` };
  return { mode, mainGuildId, vaultGuildId, at };
}

// Applies a parsed line. Returns 'applied' when the state changed, 'same' when it
// already was this state (only the time moves on), or 'stale' for a line older
// than the last one applied (a delayed or replayed message never undoes a newer
// switch).
function applyVaultState(next) {
  const current = load();
  if (next.at < current.at) return 'stale';
  const same = current.mode === next.mode && current.mainGuildId === next.mainGuildId
    && current.vaultGuildId === next.vaultGuildId;
  state = { mode: next.mode, mainGuildId: next.mainGuildId, vaultGuildId: next.vaultGuildId, at: next.at };
  save(state);
  return same ? 'same' : 'applied';
}

function getVaultState() {
  return { ...load() };
}

function isLaunched() {
  const s = load();
  return s.mode === 'launch' && SNOWFLAKE.test(String(s.vaultGuildId));
}

// Servers that are cut off while launched: the Main NorthCore named, and the
// server this bot had marked as main (passed in by settings.js). Never the Vault
// or the hub, even if a setting points there by mistake.
function detachedGuildIds(settingsMain, hub) {
  if (!isLaunched()) return [];
  const s = load();
  return [...new Set([s.mainGuildId, settingsMain])]
    .filter((id) => id && id !== s.vaultGuildId && id !== hub);
}

// The Vault server: the one NorthCore last named, plus any extra IDs given (the
// default Vault ID in config.js, so the Vault can be set up before NorthCore has
// ever sent a bc!vault line).
function isVaultGuild(guildId, extraIds = []) {
  if (!guildId) return false;
  const known = [load().vaultGuildId, ...extraIds].filter(Boolean);
  return known.includes(guildId);
}

// Tests only: forget the cached state so the file is read again.
function resetVaultCache() {
  state = null;
}

module.exports = {
  MODES,
  DETACHED_MESSAGE,
  parseVaultLine,
  applyVaultState,
  getVaultState,
  isLaunched,
  detachedGuildIds,
  isVaultGuild,
  resetVaultCache,
};
