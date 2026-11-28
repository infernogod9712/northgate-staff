// tools/check-vault.js
// Checks that NorthOperations OS follows NorthCore OS's Main / Vault switch
// (handlers/vault.js) and that a taken-over Main can never reach HR.
//
//   npm run check      (runs this after the other checks)
//
// Everything runs on fakes in a scratch data folder. Nothing talks to Discord.

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'ngs-check-vault-'));
process.env.NGS_DATA_DIR = DATA;
process.env.DOTENV_CONFIG_QUIET = 'true';
process.env.DISCORD_TOKEN = 'test-token';
process.env.CLIENT_ID = '';
process.env.OWNER_ID_1 = '100000000000000001';
process.env.OWNER_ID_2 = '';
process.env.NORTHCORE_BOT_ID = '900000000000000099';
process.env.BC_CHANNEL_ID = '600000000000000099';
process.env.VAULT_GUILD_ID = '300000000000000003';
process.env.GOOGLE_CREDENTIALS_FILE = path.join(DATA, 'no-credentials-here.json');

const ROOT = path.join(__dirname, '..');
const settings = require(path.join(ROOT, 'handlers', 'settings'));
const vault = require(path.join(ROOT, 'handlers', 'vault'));
const { handleBotMessage, pendingHire } = require(path.join(ROOT, 'handlers', 'botcomms'));
const { canManageHR, canManageStaff } = require(path.join(ROOT, 'handlers', 'permissions'));
const { startHrCommand, VAULT_NOT_SET_UP } = require(path.join(ROOT, 'handlers', 'hrcommand'));
const { refuseDetachedInteraction, refuseDetachedMessage } = require(path.join(ROOT, 'handlers', 'detached'));
const configCommand = require(path.join(ROOT, 'commands', 'config'));

const MAIN = '100000000000000001';
const HUB = '200000000000000002';
const VAULT = '300000000000000003';
const HOME = '400000000000000004'; // Beanz can o' beanz Bot Home
const NORTHCORE = process.env.NORTHCORE_BOT_ID;
const BC = process.env.BC_CHANNEL_ID;
const HR_MAIN = '500000000000000001';
const HR_VAULT = '500000000000000002';
const LEAD = '500000000000000003';
const OWNER = process.env.OWNER_ID_1;

let failures = 0;
async function check(label, fn) {
  try {
    const result = await fn();
    if (result === true) console.log(`  PASS  ${label}`);
    else { failures += 1; console.log(`  FAIL  ${label}  <- ${result}`); }
  } catch (err) {
    failures += 1;
    console.log(`  FAIL  ${label}  <- threw: ${err.stack.split('\n').slice(0, 3).join(' | ')}`);
  }
}
const section = (t) => console.log(`\n${t}\n${'-'.repeat(70)}`);

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

function fakeClient() {
  const channels = new Map();
  return {
    guilds: { cache: new Map() },
    channels: { fetch: async (id) => { if (!channels.has(id)) throw new Error('Unknown Channel'); return channels.get(id); } },
    _channels: channels,
  };
}
function fakeGuild(client, id) {
  const g = { id, client, members: { store: new Map() } };
  g.members.fetch = async (userId) => { if (!g.members.store.has(userId)) throw new Error('Unknown Member'); return g.members.store.get(userId); };
  client.guilds.cache.set(id, g);
  return g;
}
function addChannel(client, id, guildId) {
  const c = { id, guildId };
  client._channels.set(id, c);
  return c;
}
function join(guild, userId, roleIds = [], admin = false) {
  const m = { id: userId, guild, client: guild.client, user: { id: userId }, permissions: { has: () => admin }, roles: { cache: new Set(roleIds) } };
  guild.members.store.set(userId, m);
  return m;
}
function botMessage(w, { authorId = NORTHCORE, content, channelId = BC, guild = w.home }) {
  const m = { content, author: { id: authorId, bot: true }, guild, channel: { id: channelId }, client: w.client, replies: [], reactions: [] };
  m.reply = async (p) => { m.replies.push(p); };
  m.react = async (e) => { m.reactions.push(e); };
  return m;
}
function fakeInteraction({ guild, member, userId, options = {}, kind = 'command' }) {
  const i = { guildId: guild.id, guild, member, user: { id: userId }, replies: [], deferred: false };
  const get = (name) => (options[name] === undefined ? null : options[name]);
  i.options = { getString: get, getRole: get, getUser: get, getChannel: get, getInteger: get };
  i.isAutocomplete = () => kind === 'autocomplete';
  i.isRepliable = () => kind !== 'autocomplete';
  i.respond = async (list) => { i.replies.push({ autocomplete: list }); };
  i.reply = async (p) => { i.replies.push(p); };
  i.deferReply = async () => { i.deferred = true; };
  i.editReply = async (p) => { i.replies.push(p); };
  return i;
}
const text = (r) => (typeof r === 'string' ? r : `${r?.content || ''} ${JSON.stringify((r?.embeds || []).map((e) => (e.toJSON ? e.toJSON() : e)))}`);

let clock = 1_700_000_000_000;
const line = (mode, at = (clock += 1000)) => `bc!vault ${mode} ${MAIN} ${VAULT} ${at}`;

// A fresh world: Main and the hub marked, Main's HR role and ticket bot saved,
// Staff Leadership in the hub, nothing set in the Vault yet.
function world() {
  for (const f of fs.readdirSync(DATA)) fs.rmSync(path.join(DATA, f), { force: true });
  vault.resetVaultCache();
  const client = fakeClient();
  const w = { client, main: fakeGuild(client, MAIN), hub: fakeGuild(client, HUB), vault: fakeGuild(client, VAULT), home: fakeGuild(client, HOME) };
  settings.setServer('main', MAIN);
  settings.setServer('hub', HUB);
  settings.updateSettings(MAIN, { hrRole: HR_MAIN, ticketBot: NORTHCORE });
  settings.updateSettings(HUB, { staffLeadershipRole: LEAD });
  return w;
}
async function switchTo(w, mode) {
  const m = botMessage(w, { content: line(mode) });
  await handleBotMessage(m);
  return m;
}

(async () => {
  console.log('\nNORTHOPS VAULT CHECK');
  console.log('='.repeat(70));

  // =========================================================================
  section('Reading bc!vault');
  // =========================================================================
  await check('a good line reads as mode, both servers and the time', () => {
    const got = vault.parseVaultLine(`LAUNCH ${MAIN} ${VAULT} 1700000000000`);
    return JSON.stringify(got) === JSON.stringify({ mode: 'launch', mainGuildId: MAIN, vaultGuildId: VAULT, at: 1700000000000 }) || JSON.stringify(got);
  });

  await check('a bad mode, bad IDs, the same server twice or a bad time are refused', () => {
    const bad = [
      `nuke ${MAIN} ${VAULT} 1`, `launch notanid ${VAULT} 1`, `launch ${MAIN} ${MAIN} 1`,
      `launch ${MAIN} ${VAULT} soon`, `launch ${MAIN} ${VAULT}`, `launch ${MAIN} ${VAULT} 0`,
    ];
    const accepted = bad.filter((t) => !vault.parseVaultLine(t).error);
    return !accepted.length || `accepted ${JSON.stringify(accepted)}`;
  });

  // =========================================================================
  section('Who bc!vault is accepted from');
  // =========================================================================
  await check('NorthCore OS in #bc-comms switches the mode and gets a ✅', async () => {
    const w = world();
    const m = await switchTo(w, 'launch');
    if (vault.getVaultState().mode !== 'launch') return `mode is ${vault.getVaultState().mode}`;
    return m.reactions.includes('✅') || 'no ✅';
  });

  await check('another bot in #bc-comms is ignored', async () => {
    const w = world();
    const m = botMessage(w, { authorId: '900000000000000077', content: line('launch') });
    const handled = await handleBotMessage(m);
    return (handled === null && vault.getVaultState().mode === 'main') || `handled ${JSON.stringify(handled)}, mode ${vault.getVaultState().mode}`;
  });

  await check('NorthCore OS outside #bc-comms (even where it is the saved ticket bot) changes nothing', async () => {
    const w = world();
    const m = botMessage(w, { content: line('launch'), channelId: '600000000000000010', guild: w.main });
    await handleBotMessage(m);
    if (vault.getVaultState().mode !== 'main') return 'it switched';
    return /only accepted from NorthCore OS in the bot communication channel/.test(text(m.replies[0])) || text(m.replies[0]);
  });

  await check('a bad bc!vault line changes nothing and says why', async () => {
    const w = world();
    const m = botMessage(w, { content: `bc!vault explode ${MAIN} ${VAULT} 5` });
    await handleBotMessage(m);
    return (vault.getVaultState().mode === 'main' && /Could not read that bc!vault/.test(text(m.replies[0]))) || text(m.replies[0]);
  });

  await check('an older line never undoes a newer switch', async () => {
    const w = world();
    await handleBotMessage(botMessage(w, { content: line('launch', 2_000_000_000_000) }));
    await handleBotMessage(botMessage(w, { content: line('main', 1_000_000_000_000) }));
    return vault.getVaultState().mode === 'launch' || `mode ${vault.getVaultState().mode}`;
  });

  await check('a repeat of the same state is quiet (NorthCore repeats it on every start)', async () => {
    const w = world();
    await switchTo(w, 'launch');
    const again = await switchTo(w, 'launch');
    return (!again.reactions.length && !again.replies.length) || 'it reacted or replied';
  });

  await check('the state is saved and read back after a restart', async () => {
    const w = world();
    await switchTo(w, 'launch');
    vault.resetVaultCache();
    const s = vault.getVaultState();
    const file = JSON.parse(fs.readFileSync(path.join(DATA, 'vault-state.json'), 'utf8'));
    return (s.mode === 'launch' && s.vaultGuildId === VAULT && file.mode === 'launch') || JSON.stringify(s);
  });

  await check('a broken state file is set aside and the bot runs in normal mode', () => {
    world();
    fs.writeFileSync(path.join(DATA, 'vault-state.json'), '{ not json');
    vault.resetVaultCache();
    const errors = [];
    const original = console.error;
    console.error = (...a) => errors.push(a.join(' '));
    try {
      const s = vault.getVaultState();
      const aside = fs.readdirSync(DATA).some((f) => f.startsWith('vault-state.json.broken-'));
      return (s.mode === 'main' && aside && errors.length === 1) || JSON.stringify({ s, aside, errors });
    } finally {
      console.error = original;
    }
  });

  // =========================================================================
  section('Launch: the Vault is main, the original Main is cut off');
  // =========================================================================
  await check('main-server lookups read the Vault, the hub stays the hub', async () => {
    const w = world();
    settings.updateSettings(VAULT, { hrRole: HR_VAULT });
    await switchTo(w, 'launch');
    const servers = settings.getServers();
    const m = settings.mainSettings();
    return (servers.main === VAULT && servers.hub === HUB && m.hrRole === HR_VAULT) || JSON.stringify({ servers, m });
  });

  await check('commands, buttons and autocomplete from the original Main are refused', async () => {
    const w = world();
    await switchTo(w, 'launch');
    const command = fakeInteraction({ guild: w.main, userId: '700000000000000001' });
    const auto = fakeInteraction({ guild: w.main, userId: '700000000000000001', kind: 'autocomplete' });
    const results = [await refuseDetachedInteraction(command), await refuseDetachedInteraction(auto)];
    if (results.some((r) => r !== true)) return `not refused: ${JSON.stringify(results)}`;
    const { MessageFlags } = require('discord.js');
    const reply = command.replies[0];
    if (reply?.content !== vault.DETACHED_MESSAGE || reply.flags !== MessageFlags.Ephemeral) return JSON.stringify(command.replies);
    return JSON.stringify(auto.replies) === JSON.stringify([{ autocomplete: [] }]) || JSON.stringify(auto.replies);
  });

  await check('prefix commands in the original Main get the notice, other messages are ignored quietly', async () => {
    const w = world();
    await switchTo(w, 'launch');
    const make = (content) => { const m = { content, guild: w.main, replies: [] }; m.reply = async (p) => m.replies.push(p); return m; };
    const prefix = make('d!impersonate @someone hire');
    const chat = make('hello');
    const r = [await refuseDetachedMessage(prefix), await refuseDetachedMessage(chat)];
    return (r[0] && r[1] && prefix.replies.length === 1 && chat.replies.length === 0) || JSON.stringify({ r, prefix: prefix.replies, chat: chat.replies });
  });

  await check('the hub and the Vault are not cut off', async () => {
    const w = world();
    await switchTo(w, 'launch');
    const r = [
      await refuseDetachedInteraction(fakeInteraction({ guild: w.hub, userId: '1' })),
      await refuseDetachedInteraction(fakeInteraction({ guild: w.vault, userId: '1' })),
    ];
    return r.every((x) => x === false) || JSON.stringify(r);
  });

  await check('the HR role in the original Main no longer works, even from the hub', async () => {
    const w = world();
    await switchTo(w, 'launch');
    join(w.main, '700000000000000002', [HR_MAIN]);
    const inHub = join(w.hub, '700000000000000002', []);
    return (await canManageHR(inHub)) === false || 'Main HR role still trusted';
  });

  await check('Administrators of the original Main are not trusted for HR or Staff Leadership', async () => {
    const w = world();
    await switchTo(w, 'launch');
    const admin = join(w.main, '700000000000000003', [], true);
    const r = [await canManageHR(admin), await canManageStaff(admin)];
    return r.every((x) => x === false) || JSON.stringify(r);
  });

  await check('Staff Leadership in the hub still works, and the Vault HR role works once set', async () => {
    const w = world();
    settings.updateSettings(VAULT, { hrRole: HR_VAULT });
    await switchTo(w, 'launch');
    const lead = join(w.hub, '700000000000000004', [LEAD]);
    join(w.vault, '700000000000000005', [HR_VAULT]);
    const hrFromHub = join(w.hub, '700000000000000005', []);
    const r = [await canManageHR(lead), await canManageHR(hrFromHub)];
    return r.every((x) => x === true) || JSON.stringify(r);
  });

  await check('a Vault that is not set up says so plainly, and never falls back to Main', async () => {
    const w = world();
    await switchTo(w, 'launch');
    join(w.main, '700000000000000006', [HR_MAIN]);
    const member = join(w.vault, '700000000000000006', []);
    const i = fakeInteraction({ guild: w.vault, member, userId: '700000000000000006' });
    const allowed = await startHrCommand(i);
    return (allowed === false && text(i.replies[0]).includes(VAULT_NOT_SET_UP)) || text(i.replies[0]);
  });

  // =========================================================================
  section('Test mode and landing');
  // =========================================================================
  await check('test mode blocks nothing and Main stays main', async () => {
    const w = world();
    await switchTo(w, 'test');
    const hrMember = join(w.main, '700000000000000007', [HR_MAIN]);
    const r = [
      settings.getServers().main === MAIN,
      await refuseDetachedInteraction(fakeInteraction({ guild: w.main, userId: '1' })) === false,
      await canManageHR(hrMember) === true,
    ];
    return r.every(Boolean) || JSON.stringify(r);
  });

  await check('landing (mode main) puts everything back as it was', async () => {
    const w = world();
    await switchTo(w, 'launch');
    await switchTo(w, 'main');
    const hrMember = join(w.main, '700000000000000008', [HR_MAIN]);
    const r = [
      settings.getServers().main === MAIN,
      settings.isDetachedGuild(MAIN) === false,
      await canManageHR(hrMember) === true,
    ];
    return r.every(Boolean) || JSON.stringify(r);
  });

  // =========================================================================
  section('bc!hire from #bc-comms');
  // =========================================================================
  await check('a ticket in the main server is accepted and saved against the ticket', async () => {
    const w = world();
    addChannel(w.client, '600000000000000020', MAIN);
    const m = botMessage(w, { content: `bc!hire 600000000000000020 700000000000000009 New Hire 12345` });
    await handleBotMessage(m);
    const saved = pendingHire('600000000000000020');
    return (saved?.discordId === '700000000000000009' && saved.guildId === MAIN && m.reactions.includes('✅')) || JSON.stringify({ saved, replies: m.replies });
  });

  await check('a ticket in any other server is refused', async () => {
    const w = world();
    addChannel(w.client, '600000000000000021', HUB);
    const m = botMessage(w, { content: `bc!hire 600000000000000021 700000000000000009 New Hire 12345` });
    await handleBotMessage(m);
    return (pendingHire('600000000000000021') === null && /in the main server/.test(text(m.replies[0]))) || text(m.replies[0]);
  });

  await check('the old form without a ticket ID is refused in #bc-comms', async () => {
    const w = world();
    const m = botMessage(w, { content: `bc!hire 700000000000000009 New Hire 12345` });
    await handleBotMessage(m);
    return (pendingHire(BC) === null && /name the ticket first/.test(text(m.replies[0]))) || text(m.replies[0]);
  });

  await check('while launched, a Vault ticket is accepted and an original Main ticket is refused', async () => {
    const w = world();
    await switchTo(w, 'launch');
    addChannel(w.client, '600000000000000022', VAULT);
    addChannel(w.client, '600000000000000023', MAIN);
    await handleBotMessage(botMessage(w, { content: `bc!hire 600000000000000022 700000000000000010 Vault Hire 1` }));
    const refused = botMessage(w, { content: `bc!hire 600000000000000023 700000000000000011 Main Hire 2` });
    await handleBotMessage(refused);
    const r = [pendingHire('600000000000000022')?.guildId === VAULT, pendingHire('600000000000000023') === null];
    return r.every(Boolean) || JSON.stringify({ r, replies: refused.replies });
  });

  await check('while launched, bc! lines posted inside the original Main are ignored', async () => {
    const w = world();
    await switchTo(w, 'launch');
    const m = botMessage(w, { content: `bc!hire 700000000000000012 Main Hire 3`, channelId: '600000000000000024', guild: w.main });
    const handled = await handleBotMessage(m);
    return (handled === null && pendingHire('600000000000000024') === null) || JSON.stringify(handled);
  });

  // =========================================================================
  section('/config and the Vault');
  // =========================================================================
  async function runConfig(guild, options) {
    const i = fakeInteraction({ guild, member: join(guild, OWNER, [], true), userId: OWNER, options });
    await configCommand.execute(i);
    return i;
  }

  await check('the Vault takes main-server settings ahead of time without becoming main', async () => {
    const w = world();
    const i = await runConfig(w.vault, { hr_role: { id: HR_VAULT } });
    const r = [settings.getSettings(VAULT).hrRole === HR_VAULT, settings.getServers().main === MAIN];
    return r.every(Boolean) || `${JSON.stringify(r)} ${text(i.replies[0])}`;
  });

  await check('server:main cannot be changed while launched', async () => {
    const w = world();
    await switchTo(w, 'launch');
    const i = await runConfig(w.hub, { server: 'main' });
    let raw;
    try { raw = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8')).servers.main; } catch { raw = null; }
    return (raw === MAIN && /cannot be changed/.test(text(i.replies[0]))) || `${raw} ${text(i.replies[0])}`;
  });

  console.log(`\nRESULT\n${'='.repeat(70)}`);
  if (failures) {
    console.log(`  ${failures} VAULT CHECK(S) FAILED`);
    process.exit(1);
  }
  console.log('  ALL VAULT CHECKS PASSED');
})();
