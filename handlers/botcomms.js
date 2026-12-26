// botcomms.js
// Messages from other NorthGate bots, prefixed bc! ("bot communication").
//
//   bc!hire <ticket channel ID> <Discord ID> <nickname> <Roblox ID>   (new)
//   bc!hire <Discord ID> <nickname> <Roblox ID>                       (old)
//   bc!vault <main|test|launch> <Main ID> <Vault ID> <unix millis>
//   bc!defcon <1-6|off> <unix millis>   (DEFCON 3 or stronger pauses commands, handlers/defcon.js)
//
// bc!vault tells this bot which server NorthCore OS is running in (see
// handlers/vault.js). It is only accepted from NorthCore OS itself
// (config.northCoreBotId), and only in #bc-comms (config.bcChannelId), a channel
// in Beanz can o' beanz Bot Home that a takeover of Main cannot reach.
//
// bc!hire now arrives in #bc-comms too. There it must name the ticket, and the
// ticket must be in the main server as things stand right now (the Vault while
// the Vault is active). The old form inside a ticket still works.
//
// The ticket bot sends this when a hiring ticket opens. The new form is posted in
// the bot communication channel and names the ticket; the old form was posted
// inside the ticket itself, and is still accepted so the two bots can update at
// different times. The details are remembered against that ticket channel, so when the ticket handler later runs
// /hire in the same channel they only have to pick the department, sheet_rank and
// rank. The nickname may have spaces in it: the first word is the Discord ID, the
// last is the Roblox ID, and everything in between is the nickname.
//
// Only the bot set with /config ticket_bot is listened to. A person or any other
// bot typing bc!hire is ignored, because otherwise anyone could put their own
// details on someone's hire.
//
// Kept in data/pendinghires.json (gitignored) so a restart does not lose a
// ticket's details. Only what /hire needs is kept, and an entry is removed as
// soon as /hire uses it, when the ticket channel is deleted, or after 30 days.

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { getSettings, getServers, isDetachedGuild } = require('./settings');
const vault = require('./vault');

const DATA_DIR = process.env.NGS_DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'pendinghires.json');

const defcon = require('./defcon');

const PREFIX = 'bc!';
const MAX_AGE = 30 * 86_400_000;
const SNOWFLAKE = /^\d{17,20}$/;
const NICKNAME_MAX = 50;

function readStore() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('[bc] could not read pendinghires.json:', err.message);
    return {};
  }
}

function writeStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(store, null, 2));
}

// Drops entries older than MAX_AGE. Returns true if anything was dropped.
function prune(store, now) {
  let dropped = false;
  for (const [channelId, entry] of Object.entries(store)) {
    if (!(now - entry.at <= MAX_AGE)) {
      delete store[channelId];
      dropped = true;
    }
  }
  return dropped;
}

// "<Discord ID> <nickname> <Roblox ID>" -> { discordId, nickname, robloxId } or { error }.
function parseHire(text) {
  const parts = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  const usage = 'send it as bc!hire <ticket channel ID> <Discord ID> <nickname> <Roblox ID>';
  if (parts.length < 3) return { error: `it needs a Discord ID, a nickname and a Roblox ID (${usage})` };

  const discordId = parts[0].replace(/^<@!?(\d+)>$/, '$1');
  if (!SNOWFLAKE.test(discordId)) return { error: `"${parts[0].slice(0, 40)}" is not a Discord ID (${usage})` };

  const robloxId = parts[parts.length - 1];
  if (!/^\d{1,20}$/.test(robloxId)) return { error: `"${robloxId.slice(0, 40)}" is not a Roblox ID (${usage})` };

  const nickname = parts.slice(1, -1).join(' ');
  if (nickname.length > NICKNAME_MAX) return { error: `the nickname is longer than ${NICKNAME_MAX} characters` };
  return { discordId, nickname, robloxId };
}

// Either form of bc!hire. The new form starts with two IDs (the ticket channel,
// then the person) and has at least four parts; anything else is read as the old
// form. Returns { ticketChannelId?, discordId, nickname, robloxId } or { error }.
function parseHireLine(text) {
  const parts = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  const isId = (part) => SNOWFLAKE.test(String(part ?? '').replace(/^<[@#]!?(\d+)>$/, '$1'));
  if (parts.length >= 4 && isId(parts[0]) && isId(parts[1])) {
    const ticketChannelId = parts[0].replace(/^<#(\d+)>$/, '$1');
    const parsed = parseHire(parts.slice(1).join(' '));
    return parsed.error ? parsed : { ticketChannelId, ...parsed };
  }
  return parseHire(text);
}

// The named ticket channel must be one this bot can see, in the expected server:
// the bc! message's own server, or (for a line in #bc-comms) the main server as
// things stand right now. Skipped when there is no client to ask (tests).
async function ticketInGuild(message, channelId, expectedGuildId) {
  if (typeof message.client?.channels?.fetch !== 'function') return true;
  const channel = await message.client.channels.fetch(channelId).catch(() => null);
  if (!channel) return false;
  const guildId = channel.guildId ?? channel.guild?.id;
  return !guildId || guildId === expectedGuildId;
}

// bc!vault from NorthCore OS in #bc-comms.
async function handleVaultLine(message, text, say) {
  const parsed = vault.parseVaultLine(text);
  if (parsed.error) {
    await say(`❌ Could not read that bc!vault: ${parsed.error}. Nothing was changed.`);
    return;
  }
  const result = vault.applyVaultState(parsed);
  if (result === 'stale') {
    console.warn(`[bc] ignored a bc!vault ${parsed.mode} older than the state already applied.`);
    return;
  }
  if (result === 'same') return; // NorthCore repeats its state on every start
  console.log(`[bc] vault mode is now "${parsed.mode}" (Main ${parsed.mainGuildId}, Vault ${parsed.vaultGuildId}).`);
  await message.react('✅').catch(() => {});
}

// Called for every message a bot sends. Returns { command } when it was a bc!
// message from the trusted ticket bot (handled, even if it was malformed), or
// null when it is none of this file's business.
async function handleBotMessage(message, now = Date.now(), { quiet = false } = {}) {
  const content = String(message.content ?? '').trim();
  if (!message.guild || !content.toLowerCase().startsWith(PREFIX)) return null;
  // A Main cut off by the Vault is not listened to at all.
  if (isDetachedGuild(message.guild.id)) return null;

  const inBcChannel = !!config.bcChannelId && message.channel?.id === config.bcChannelId;
  const fromNorthCore = !!config.northCoreBotId && message.author?.id === config.northCoreBotId;
  // The ticket bot saved with /config, here or (for #bc-comms) in the main server.
  const savedTicketBot = getSettings(message.guild.id).ticketBot
    || (inBcChannel ? getSettings(getServers().main).ticketBot : null);
  const trusted = (inBcChannel && fromNorthCore) || (!!savedTicketBot && message.author?.id === savedTicketBot);
  if (!trusted) return null;

  const say = quiet
    ? async () => {}
    : (text) => message.reply({ content: text, allowedMentions: { parse: [], repliedUser: false } }).catch(() => {});
  const [word = '', ...rest] = content.slice(PREFIX.length).trim().split(/\s+/);
  const command = word.toLowerCase();

  if (command === 'vault') {
    // Only NorthCore OS, only in #bc-comms. A saved ticket bot posting in a ticket
    // cannot switch the Vault.
    if (!(inBcChannel && fromNorthCore)) {
      await say('❌ bc!vault is only accepted from NorthCore OS in the bot communication channel. Nothing was changed.');
      return { command };
    }
    await handleVaultLine(message, rest.join(' '), say);
    return { command };
  }

  if (command === 'defcon') {
    if (!(inBcChannel && fromNorthCore)) {
      await say('❌ bc!defcon is only accepted from NorthCore OS in the bot communication channel. Nothing was changed.');
      return { command };
    }
    const parsed = defcon.parseDefconLine(rest.join(' '));
    if (parsed.error) {
      await say(`❌ Could not read that bc!defcon: ${parsed.error}. Nothing was changed.`);
      return { command };
    }
    if (defcon.applyDefcon(parsed)) {
      console.log(`[bc] DEFCON is now ${parsed.level ?? 'off'}${defcon.pausedLevel() ? ': commands paused for everyone but the bot owners' : ''}.`);
      if (!quiet) await message.react('✅').catch(() => {});
    }
    return { command };
  }

  if (command !== 'hire') {
    await say(`❌ I do not know the bot command \`bc!${command.slice(0, 30)}\`. Nothing was saved.`);
    return { command: command.slice(0, 30) || '(blank)' };
  }

  const parsed = parseHireLine(rest.join(' '));
  if (parsed.error) {
    await say(`❌ Could not read that bc!hire: ${parsed.error}. Nothing was saved.`);
    return { command };
  }

  const { ticketChannelId, ...details } = parsed;
  if (inBcChannel && !ticketChannelId) {
    await say('❌ Could not read that bc!hire: in this channel it has to name the ticket first (bc!hire <ticket channel ID> <Discord ID> <nickname> <Roblox ID>). Nothing was saved.');
    return { command };
  }
  // In #bc-comms the ticket lives in the main server (the Vault while it is
  // active); anywhere else it must be in the same server as the message.
  const ticketGuildId = inBcChannel ? getServers().main : message.guild.id;
  if (ticketChannelId && (!ticketGuildId || !(await ticketInGuild(message, ticketChannelId, ticketGuildId)))) {
    const where = inBcChannel ? 'the main server' : 'this server';
    await say(`❌ Could not read that bc!hire: I cannot see a ticket channel ${ticketChannelId} in ${where}. Nothing was saved.`);
    return { command };
  }

  const store = readStore();
  prune(store, now);
  store[ticketChannelId || message.channel.id] = { ...details, guildId: ticketGuildId, at: now };
  writeStore(store);
  await message.react('✅').catch(() => {});
  return { command };
}

// The details the ticket bot sent in this channel, or null.
function pendingHire(channelId, now = Date.now()) {
  if (!channelId) return null;
  const store = readStore();
  if (prune(store, now)) writeStore(store);
  return store[channelId] || null;
}

function clearPendingHire(channelId) {
  const store = readStore();
  if (!store[channelId]) return false;
  delete store[channelId];
  writeStore(store);
  return true;
}

// A bc!hire posted while this bot is offline or restarting is never seen, so on
// start it reads the recent ones in #bc-comms it hasn't put a ✅ on yet. Quiet,
// so a line for a ticket that's gone doesn't get an error reply every restart.
async function catchUpHires(client) {
  if (!config.bcChannelId) return 0;
  const channel = await client.channels.fetch(config.bcChannelId).catch(() => null);
  if (!channel?.messages?.fetch) return 0;
  const recent = await channel.messages.fetch({ limit: 50 }).catch(() => null);
  if (!recent) return 0;
  let caught = 0;
  for (const message of [...recent.values()].reverse()) {
    const text = String(message.content ?? '').trim();
    // bc!defcon lines are replayed too, oldest first; older ones are ignored.
    if (/^bc!defcon\s/i.test(text)) {
      await handleBotMessage(message, Date.now(), { quiet: true });
      continue;
    }
    if (!/^bc!hire\s/i.test(text)) continue;
    if (Date.now() - message.createdTimestamp > MAX_AGE) continue;
    if (message.reactions?.cache?.get('✅')?.me) continue;
    const handled = await handleBotMessage(message, Date.now(), { quiet: true });
    if (handled) caught++;
  }
  return caught;
}

module.exports = { handleBotMessage, catchUpHires, parseHire, parseHireLine, pendingHire, clearPendingHire, PREFIX, MAX_AGE };
