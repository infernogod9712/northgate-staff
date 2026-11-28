// botoutput.js
// Copies the bot's warnings and errors into a Discord channel (#bot-outputs in
// Beanz can o' beanz Bot Home), so a problem shows up without anyone opening
// the Pi's logs.
//
// console.error and console.warn still print to the terminal exactly as before.
// Every line they print is also queued here and sent every few seconds as one
// code-block message, through one of two ways out:
//   - a webhook, when BOT_OUTPUT_WEBHOOK_URL is set in .env. Works before the bot
//     has logged in and while it is crashing, because it needs nothing but fetch.
//     The URL is a secret: it is only ever read from .env, never printed.
//   - otherwise the logged-in bot, posting in the channel with the given ID.
//
// Rules that keep this from making things worse:
//   - A failed send is only ever printed with the ORIGINAL console functions, so
//     a broken channel can never feed its own error back in and loop.
//   - The same line repeated is grouped as one line with "x47".
//   - At most MAX_PER_MINUTE messages a minute; the rest waits for the next one.
//   - Anything shaped like a secret (bot tokens, webhook URLs, "Bot ..." headers,
//     the real token and webhook URL, Google private keys) becomes <REDACTED>.
//   - Long output goes as a .txt file instead of a message.
//   - Until there is a way out, lines wait in the queue (up to QUEUE_CAP).
//   - On shutdown it tries one last send, with a short time limit.
//
// No imports from this repo, so the same file works in the other NorthGate bots.

const util = require('util');

const FLUSH_MS = 5000;
const QUEUE_CAP = 200;
const MAX_PER_MINUTE = 10;
const MESSAGE_LIMIT = 1900;
const EXIT_FLUSH_MS = 3000;
const FILE_NAME = 'bot-output.txt';

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /"private_key"\s*:\s*"[^"]*"/g,
  /https?:\/\/(?:[\w-]+\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d+\/[\w-]+/gi,
  /\bBot\s+[\w.-]{20,}/g,
  /\b[MN][\w-]{23,27}\.[\w-]{6}\.[\w-]{27,40}\b/g,
];

function redact(text, extraSecrets = []) {
  let out = String(text);
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 8) out = out.split(secret).join('<REDACTED>');
  }
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '<REDACTED>');
  return out;
}

function stamp(date = new Date()) {
  return date.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

// Way out 1: a webhook. fetchImpl is swappable for the checks.
function webhookTransport(url, username, fetchImpl = globalThis.fetch) {
  return {
    ready: () => true,
    async send({ content, file }) {
      let response;
      if (file) {
        const form = new FormData();
        form.append('payload_json', JSON.stringify({ content, username, allowed_mentions: { parse: [] } }));
        form.append('files[0]', new Blob([file.data], { type: 'text/plain' }), file.name);
        response = await fetchImpl(url, { method: 'POST', body: form });
      } else {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content, username, allowed_mentions: { parse: [] } }),
        });
      }
      // Only the status: the URL never goes into an error message.
      if (!response || !response.ok) throw new Error(`webhook answered HTTP ${response ? response.status : 'nothing'}`);
    },
  };
}

// Way out 2: the logged-in bot posting in a channel. Not ready until the bot is
// online; the channel is fetched once and then reused.
function clientTransport(client, channelId) {
  let channel = null;
  let fetching = false;
  return {
    ready() {
      if (channel) return true;
      if (!client.isReady() || fetching) return false;
      channel = client.channels.cache.get(channelId) || null;
      if (!channel) {
        fetching = true;
        client.channels.fetch(channelId)
          .then((found) => { channel = found && typeof found.send === 'function' ? found : null; })
          .catch(() => {})
          .finally(() => { fetching = false; });
      }
      return Boolean(channel);
    },
    async send({ content, file }) {
      await channel.send({
        content,
        files: file ? [{ attachment: Buffer.from(file.data, 'utf8'), name: file.name }] : [],
        allowedMentions: { parse: [] },
      });
    },
  };
}

// The queue and the sending rules. transport is { ready(), send({ content, file }) };
// originals are the real console functions; now() is the clock.
function createForwarder({
  botName,
  transport,
  originals,
  secrets = [],
  now = () => Date.now(),
} = {}) {
  const queue = []; // { level, text, count }
  let dropped = 0;
  let sentTimes = [];
  let sending = false;

  function add(level, args) {
    const text = redact(util.format(...args), secrets);
    const last = queue[queue.length - 1];
    if (last && last.level === level && last.text === text) {
      last.count += 1;
      return;
    }
    queue.push({ level, text, count: 1 });
    while (queue.length > QUEUE_CAP) {
      queue.shift();
      dropped += 1;
    }
  }

  function render(entries) {
    const lines = entries.map((e) => `${e.level === 'warn' ? 'WARN ' : 'ERROR'} ${e.text}${e.count > 1 ? ` (x${e.count})` : ''}`);
    if (dropped) lines.unshift(`(${dropped} older line(s) dropped while waiting)`);
    return lines.join('\n');
  }

  async function flush() {
    if (sending || !queue.length || !transport || !transport.ready()) return false;

    const t = now();
    sentTimes = sentTimes.filter((s) => t - s < 60_000);
    if (sentTimes.length >= MAX_PER_MINUTE) return false;

    sending = true;
    const entries = queue.splice(0, queue.length);
    const body = render(entries);
    const header = `**${botName}** output, ${stamp(new Date(t))}`;
    dropped = 0;
    try {
      if (body.length > MESSAGE_LIMIT) {
        await transport.send({ content: `${header} (long, attached)`, file: { name: FILE_NAME, data: body } });
      } else {
        await transport.send({ content: `${header}\n\`\`\`\n${body.replace(/```/g, "'''")}\n\`\`\`` });
      }
      sentTimes.push(t);
      return true;
    } catch (err) {
      // Never through the wrapped console, or this would loop forever.
      originals.error('[bot-output] could not send:', redact(err && err.message, secrets));
      return false;
    } finally {
      sending = false;
    }
  }

  return { add, flush, render, get size() { return queue.length; }, get dropped() { return dropped; } };
}

// Wires it into console and the process. Uses the webhook when
// BOT_OUTPUT_WEBHOOK_URL is set, otherwise the bot and channelId. Does nothing
// when neither is available. Returns the forwarder, or null.
function startBotOutput(client, channelId, botName) {
  const webhookUrl = process.env.BOT_OUTPUT_WEBHOOK_URL || '';
  let transport = null;
  if (webhookUrl) transport = webhookTransport(webhookUrl, botName);
  else if (channelId && client) transport = clientTransport(client, channelId);
  if (!transport) return null;

  const originals = { error: console.error.bind(console), warn: console.warn.bind(console) };
  const forwarder = createForwarder({
    botName,
    transport,
    originals,
    secrets: [process.env.DISCORD_TOKEN, webhookUrl],
  });

  console.error = (...args) => { originals.error(...args); forwarder.add('error', args); };
  console.warn = (...args) => { originals.warn(...args); forwarder.add('warn', args); };

  const timer = setInterval(() => { forwarder.flush(); }, FLUSH_MS);
  timer.unref();

  let exiting = false;
  const lastFlush = (signal) => {
    if (exiting) return;
    exiting = true;
    const limit = new Promise((resolve) => setTimeout(resolve, EXIT_FLUSH_MS).unref());
    Promise.race([forwarder.flush(), limit]).finally(() => {
      if (signal) process.exit(0);
    });
  };
  process.once('SIGINT', () => lastFlush('SIGINT'));
  process.once('SIGTERM', () => lastFlush('SIGTERM'));
  process.once('beforeExit', () => lastFlush(null));

  return forwarder;
}

module.exports = {
  startBotOutput,
  createForwarder,
  webhookTransport,
  clientTransport,
  redact,
  QUEUE_CAP,
  MESSAGE_LIMIT,
  MAX_PER_MINUTE,
};
