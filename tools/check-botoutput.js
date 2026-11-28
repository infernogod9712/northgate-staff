// tools/check-botoutput.js
// Tests the bot output forwarder (handlers/botoutput.js) with a fake channel and
// a fake webhook. Never talks to Discord.
//
//   npm run check

const {
  createForwarder, webhookTransport, clientTransport, redact, QUEUE_CAP, MAX_PER_MINUTE,
} = require('../handlers/botoutput');

const FAKE_WEBHOOK = 'https://discord.com/api/webhooks/123456789012345678/fake_WEBHOOK-token';

let failures = 0;
async function check(label, fn) {
  let result;
  try {
    result = await fn();
  } catch (err) {
    result = `threw: ${err.message}`;
  }
  if (result === true) {
    console.log(`  PASS  ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${label}\n        ${result}`);
  }
}

// A transport that records what it was asked to send.
function fakeTransport({ throws = false, offline = false } = {}) {
  const sent = [];
  return {
    sent,
    ready: () => !offline,
    send: async (payload) => {
      if (throws) throw new Error('Missing Access');
      sent.push(payload);
    },
  };
}

function setup(opts = {}) {
  const transport = opts.transport || fakeTransport(opts);
  const printed = [];
  const originals = { error: (...a) => printed.push(a.join(' ')), warn: (...a) => printed.push(a.join(' ')) };
  let clock = 1_000_000;
  const forwarder = createForwarder({
    botName: 'NorthOperations OS',
    transport,
    originals,
    secrets: opts.secrets || [],
    now: () => clock,
  });
  return { forwarder, transport, printed, tick: (ms) => { clock += ms; } };
}

(async () => {
  console.log('BOT OUTPUT');
  console.log('='.repeat(70));

  await check('several lines go out as one code-block message', async () => {
    const { forwarder, transport } = setup();
    forwarder.add('error', ['[a] first']);
    forwarder.add('warn', ['[b] second']);
    await forwarder.flush();
    if (transport.sent.length !== 1) return `sent ${transport.sent.length} messages`;
    const c = transport.sent[0].content;
    return (c.includes('```') && c.includes('ERROR [a] first') && c.includes('WARN  [b] second') && c.includes('NorthOperations OS')) || c;
  });

  await check('the same line repeated is grouped with a count', async () => {
    const { forwarder, transport } = setup();
    for (let i = 0; i < 47; i++) forwarder.add('error', ['[x] same thing']);
    await forwarder.flush();
    const c = transport.sent[0].content;
    return (c.includes('(x47)') && c.split('same thing').length === 2) || c;
  });

  await check('a fake bot token, webhook URL, Bot header and private key are redacted', async () => {
    // Assembled at run time so the file never holds a whole token-shaped string
    // (GitHub push protection would block it). Fake: not any real bot's token.
    const token = ['MTIzNDU2Nzg5MDEyMzQ1Njc4OQ', 'FakeAa', 'fakefakefakefakefakefakefake12'].join('.');
    const real = 'the-real-env-token-value-123';
    const { forwarder, transport } = setup({ secrets: [real] });
    forwarder.add('error', [`login failed with ${token}`]);
    forwarder.add('error', [`hook ${FAKE_WEBHOOK}`]);
    forwarder.add('error', ['header Authorization: Bot abcdefghijklmnopqrstuvwxyz.123']);
    forwarder.add('error', [`env ${real}`]);
    forwarder.add('error', ['key -----BEGIN PRIVATE KEY-----\nMIIEvQ\n-----END PRIVATE KEY-----']);
    await forwarder.flush();
    const c = transport.sent[0].content;
    const leaked = [token, 'fake_WEBHOOK-token', 'abcdefghijklmnopqrstuvwxyz.123', real, 'MIIEvQ'].filter((s) => c.includes(s));
    if (leaked.length) return `leaked: ${leaked.join(', ')}`;
    return (c.split('<REDACTED>').length - 1 >= 5) || c;
  });

  await check('redact leaves normal text alone', async () => {
    const text = '[hire] could not read the roster: not shared';
    return redact(text) === text || redact(text);
  });

  await check('a send that throws is printed with the original console and never loops', async () => {
    const { forwarder, printed } = setup({ throws: true });
    forwarder.add('error', ['[x] boom']);
    const sent = await forwarder.flush();
    if (sent) return 'reported success';
    if (forwarder.size !== 0) return `requeued ${forwarder.size} line(s), which would loop`;
    return (printed.length === 1 && /could not send/.test(printed[0])) || JSON.stringify(printed);
  });

  await check('long output goes as a .txt attachment', async () => {
    const { forwarder, transport } = setup();
    for (let i = 0; i < 60; i++) forwarder.add('error', [`[x] line ${i} ${'y'.repeat(40)}`]);
    await forwarder.flush();
    const p = transport.sent[0];
    return (p.file && p.file.name === 'bot-output.txt' && p.file.data.includes('line 59')) || JSON.stringify(Object.keys(p));
  });

  await check(`until there is a way out lines wait, capped at ${QUEUE_CAP} with a dropped count`, async () => {
    const { forwarder } = setup({ offline: true });
    for (let i = 0; i < QUEUE_CAP + 25; i++) forwarder.add('error', [`[x] line ${i}`]);
    const sent = await forwarder.flush();
    if (sent) return 'sent while offline';
    if (forwarder.size !== QUEUE_CAP) return `queue is ${forwarder.size}`;
    return (forwarder.dropped === 25 && /25 older line/.test(forwarder.render([]))) || `dropped ${forwarder.dropped}`;
  });

  await check(`no more than ${MAX_PER_MINUTE} messages a minute`, async () => {
    const { forwarder, transport, tick } = setup();
    for (let i = 0; i < MAX_PER_MINUTE + 3; i++) {
      forwarder.add('error', [`[x] batch ${i}`]);
      await forwarder.flush();
      tick(1000);
    }
    if (transport.sent.length !== MAX_PER_MINUTE) return `sent ${transport.sent.length}`;
    tick(60_000);
    await forwarder.flush();
    return transport.sent.length === MAX_PER_MINUTE + 1 || `after a minute sent ${transport.sent.length}`;
  });

  await check('an empty queue sends nothing', async () => {
    const { forwarder, transport } = setup();
    await forwarder.flush();
    return transport.sent.length === 0 || 'sent an empty message';
  });

  // ---- the webhook way out, with a stubbed fetch ----

  function fakeFetch(status = 204) {
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push({ url, init }); return { ok: status < 300, status }; };
    return { calls, fetchImpl };
  }

  await check('webhook: a short batch is one JSON POST with the bot name and no pings', async () => {
    const f = fakeFetch();
    const { forwarder } = setup({ transport: webhookTransport(FAKE_WEBHOOK, 'NorthOperations OS', f.fetchImpl) });
    forwarder.add('error', ['[a] first']);
    await forwarder.flush();
    if (f.calls.length !== 1) return `${f.calls.length} calls`;
    const body = JSON.parse(f.calls[0].init.body);
    return (f.calls[0].url === FAKE_WEBHOOK && body.username === 'NorthOperations OS'
      && body.content.includes('[a] first') && body.allowed_mentions.parse.length === 0) || JSON.stringify(body);
  });

  await check('webhook: long output is sent as a file in a form', async () => {
    const f = fakeFetch();
    const { forwarder } = setup({ transport: webhookTransport(FAKE_WEBHOOK, 'NorthOperations OS', f.fetchImpl) });
    for (let i = 0; i < 60; i++) forwarder.add('error', [`[x] line ${i} ${'y'.repeat(40)}`]);
    await forwarder.flush();
    const form = f.calls[0].init.body;
    if (!(form instanceof FormData)) return 'not a form';
    const file = form.get('files[0]');
    const text = file && await file.text();
    return (file && file.name === 'bot-output.txt' && text.includes('line 59')
      && JSON.parse(form.get('payload_json')).username === 'NorthOperations OS') || 'file missing';
  });

  await check('webhook: a failed POST never prints the URL', async () => {
    const f = fakeFetch(404);
    const { forwarder, printed } = setup({
      transport: webhookTransport(FAKE_WEBHOOK, 'NorthOperations OS', f.fetchImpl),
      secrets: [FAKE_WEBHOOK],
    });
    forwarder.add('error', ['[x] boom']);
    await forwarder.flush();
    const out = printed.join('\n');
    if (out.includes('fake_WEBHOOK-token') || out.includes(FAKE_WEBHOOK)) return 'URL printed';
    return /HTTP 404/.test(out) || out;
  });

  await check('webhook: ready before the bot has logged in', async () => {
    return webhookTransport(FAKE_WEBHOOK, 'x', async () => ({ ok: true })).ready() === true || 'not ready';
  });

  await check('bot channel: not ready until the bot is online', async () => {
    const channel = { send: async () => {} };
    let online = false;
    const client = {
      isReady: () => online,
      channels: { cache: new Map([['900000000000000001', channel]]), fetch: async () => channel },
    };
    const t = clientTransport(client, '900000000000000001');
    if (t.ready()) return 'ready while offline';
    online = true;
    return t.ready() === true || 'not ready once online';
  });

  console.log('\nRESULT');
  console.log('='.repeat(70));
  console.log(`  ${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} FAILED`}\n`);
  process.exit(failures === 0 ? 0 : 1);
})();
