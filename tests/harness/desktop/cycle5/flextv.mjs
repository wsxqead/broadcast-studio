// FLEXTV link: the channel is prepared before every way of starting a stream to it, against a made-up service and
// a local RTMP server. Nothing leaves this computer; the test stands in for the browser.
// Usage: node flextv.mjs <new workdir>   Env: BS_PREVIEW, BS_MEDIAMTX_EXE
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { launch, startServer, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const STREAM = 'rtmp://127.0.0.1:1935/flex';
const KEY = `k-${randomBytes(9).toString('hex')}`;
let prepares = 0;
let delayMs = 0;
let failPrepare = false;
let challenge = '';
const mock = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === '/partner/oauth/signin') {
      challenge = url.searchParams.get('code_challenge');
      res.writeHead(302, { location: `${url.searchParams.get('redirect_uri')}?code=c1&state=${url.searchParams.get('state')}` });
      return res.end();
    }
    if (url.pathname === '/api/openapi/auth/token') {
      const b = JSON.parse(body);
      if (b.grant_type === 'authorization_code' && createHash('sha256').update(b.code_verifier).digest('base64url') !== challenge) return json(400, {});
      return json(200, { access_token: `a-${randomBytes(6).toString('hex')}`, refresh_token: `r-${randomBytes(6).toString('hex')}` });
    }
    if (url.pathname === '/api/openapi/broadcast/stream-info') return json(200, { url: STREAM, streamKey: KEY });
    if (url.pathname === '/api/openapi/broadcast/prepare' && req.method === 'POST') {
      prepares++;
      return setTimeout(() => (failPrepare ? json(500, {}) : json(200, {})), delayMs);
    }
    if (url.pathname === '/api/openapi/auth/revoke') return json(200, {});
    json(404, {});
  });
});

/** obs-websocket v5, only what this test sends. */
function controller(port, password) {
  const sha = (s) => createHash('sha256').update(s).digest('base64');
  return new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, 'obswebsocket.json');
    const waiting = new Map();
    let next = 1;
    const c = {
      close: () => ws.close(),
      req: (requestType) =>
        new Promise((res) => {
          const requestId = String(next++);
          waiting.set(requestId, res);
          ws.send(JSON.stringify({ op: 6, d: { requestType, requestId } }));
          setTimeout(() => res({ requestStatus: { result: false } }), 5000);
        }),
    };
    ws.onmessage = (m) => {
      const { op, d } = JSON.parse(m.data);
      if (op === 0) ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, authentication: sha(sha(password + d.authentication.salt) + d.authentication.challenge) } }));
      else if (op === 2) done(c);
      else if (op === 7) waiting.get(d.requestId)?.(d);
    };
  });
}

let app;
let server;
let ws;
try {
  server = startServer(0);
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const args = ['--dev-template', '--account-test-base', `http://127.0.0.1:${mock.address().port}`];
  app = await launch(data, { args });
  const flex = (await app.req('output.list')).outputs.find((o) => o.name.startsWith('Local A'));
  const other = (await app.req('output.list')).outputs.find((o) => o.id !== flex.id);
  const state = async (id = flex.id) => (await app.req('output.list')).outputs.find((o) => o.id === id).state;
  const until = async (fn, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) if (await fn()) return true;
    return false;
  };
  const live = () => until(async () => (await state()) === 'Streaming');
  const stopped = async () => {
    await app.req('output.stopAll');
    return until(async () => (await app.req('output.list')).outputs.every((o) => ['Idle', 'Stopped', 'Error'].includes(o.state)));
  };

  await app.evaluate(`(() => { window.__c = window.__wp('account.flextvConnect', {}); return true; })()`);
  let pending = '';
  await until(async () => (pending = (await app.req('account.flextvGet')).pendingUrl));
  await fetch(pending);
  check('linked', (await app.evaluate('window.__c')).result?.connected === true);
  await app.req('account.flextvApply', { presetId: flex.presetId ?? (await app.req('config.list')).items.streamPreset.find((p) => flex.name.startsWith(p.name))?.id });
  check('the channel has the service address', prepares === 0);

  // ---- manual RTMP stays as it was
  await app.req('output.start', { id: other.id });
  check('a channel with its own server starts without preparing', prepares === 0, `${prepares}`);
  await app.req('output.stopAll');
  await sleep(2000);

  // ---- each way of starting
  await app.req('output.start', { id: flex.id });
  check('button: prepared, then streaming', prepares === 1 && (await live()), `${prepares} ${await state()}`);
  await stopped();
  await app.req('output.startAll');
  check('start all (also shortcuts and tray): prepared, then streaming', prepares === 2 && (await live()), `${prepares}`);
  await stopped();

  const { password } = await app.req('websocket.setPassword', {});
  await app.req('websocket.set', { enabled: true, external: false, port: 4477 });
  ws = await controller(4477, password);
  delayMs = 1500;
  let reply = await ws.req('StartStream');
  await ws.req('StartStream'); // again while the channel is being opened
  check('remote control: accepted at once, one prepare', reply.requestStatus.result && (await live()) && prepares === 3, `${prepares} ${await state()}`);
  await stopped();

  reply = await ws.req('StartStream');
  await sleep(300);
  await app.req('output.stopAll');
  await sleep(3500);
  check('a stop while preparing withdraws the start', ['Idle', 'Stopped'].includes(await state()) && prepares === 4, `${await state()}`);
  delayMs = 0;

  // ---- failure: said, and the stream starts anyway
  failPrepare = true;
  await app.evaluate('window.__ev.length = 0');
  await ws.req('StartStream');
  check('prepare failed: still streaming', await live(), await state());
  const events = await app.evaluate(`window.__ev.filter((e) => e.event === 'account.flextvPrepareFailed').map((e) => e.data.reason)`);
  check('and the program is told why', events.length === 1 && events[0].startsWith('account_'), JSON.stringify(events));
  await sleep(500);
  const shown = await app.evaluate(`document.body.textContent.includes('FLEXTV 채널 준비에 실패했습니다')`);
  check('the notice is on screen', shown);
  await stopped();
  failPrepare = false;
  ws.close();
  check('closes normally', (await app.quit()) === 0);

  // ---- --startstreaming
  const before = prepares;
  app = await launch(data, { args: [...args, '--startstreaming'] });
  check('start option: prepared, then streaming', (await live()) && prepares === before + 1, `${prepares - before} ${await state()}`);
  await stopped();
  await app.req('account.flextvDisconnect');
  await sleep(1000);
  await app.req('output.start', { id: flex.id });
  check('unlinked: the hand-kept server and key stream without prepare', (await live()) && prepares === before + 1, `${prepares - before}`);
  await stopped();
  const log = readFileSync(`${data}/logs/desktop.log`, 'utf8');
  check('the stream key is not in the log', !log.includes(KEY));
  check('closes normally again', (await app.quit()) === 0);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  ws?.close();
  await app?.quit().catch(() => undefined);
  server?.kill();
  mock.close();
  if (app) purgeKeys(data);
  console.log(`CYCLE5_FLEXTV passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
