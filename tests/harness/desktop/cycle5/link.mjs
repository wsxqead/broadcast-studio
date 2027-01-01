// CHZZK and SOOP account link (OUT-04) against a made-up service. Nothing leaves this computer; the test stands
// in for the browser. The services' real behaviour is not covered. Usage: node link.mjs <new workdir>  Env: BS_PREVIEW
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const rnd = (p) => `${p}-${randomBytes(9).toString('hex')}`;
const CLIENT = rnd('id');
const SECRET = rnd('secret');
const KEYS = { chzzk: rnd('ck'), soop: rnd('sk') };
const SOOP_SERVER = 'rtmp://127.0.0.1:1935/soop';
const titles = { chzzk: 'first title', soop: 'first title' };
const seen = { revoked: 0, used: new Set(), partner: '', reused: false };
let refresh = '';
const mock = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const wrap = (content) => json(200, { code: 200, message: null, content });
    const grant = (type, token) => {
      if (type === 'refresh_token') {
        if (token !== refresh || seen.used.has(token)) seen.reused = true;
        seen.used.add(token);
      }
      refresh = rnd('r');
      return refresh;
    };
    const path = url.pathname;
    if (path === '/chzzk/account-interlock') {
      res.writeHead(302, { location: `${url.searchParams.get('redirectUri')}?code=c1&state=${url.searchParams.get('state')}` });
      return res.end();
    }
    if (path === '/chzzk/auth/v1/token') {
      const b = JSON.parse(body);
      if (b.clientId !== CLIENT || b.clientSecret !== SECRET) return json(401, {});
      return wrap({ accessToken: 'acc', refreshToken: grant(b.grantType, b.refreshToken), tokenType: 'Bearer', expiresIn: '86400' });
    }
    if (path === '/chzzk/auth/v1/token/revoke') return (seen.revoked++, json(200, { code: 200 }));
    if (path === '/chzzk/open/v1/streams/key') return req.headers.authorization === 'Bearer acc' ? wrap({ streamKey: KEYS.chzzk }) : json(401, {});
    if (path === '/chzzk/open/v1/lives/setting') {
      if (req.headers.authorization !== 'Bearer acc') return json(401, {});
      if (req.method === 'PATCH') titles.chzzk = JSON.parse(body).defaultLiveTitle;
      return wrap({ defaultLiveTitle: titles.chzzk, category: null, tags: [] });
    }
    const f = new URLSearchParams(body);
    if (path === '/soop/auth/code') return json(200, {}); // the browser step is made by hand below
    if (path === '/soop/auth/token') {
      if (f.get('client_id') !== CLIENT || f.get('client_secret') !== SECRET) return json(401, {});
      return json(200, { access_token: 'acc', refresh_token: grant(f.get('grant_type'), f.get('refresh_token')), token_type: 'Bearer', expires_in: 28800 });
    }
    if (path === '/soop/broad/rtmp') {
      seen.partner = f.get('platform_type');
      if (f.get('access_token') !== 'acc') return json(200, { result: -1, msg: 'no' });
      return json(200, { result: 1, msg: 'Success', data: { rtmp: SOOP_SERVER, key: KEYS.soop, data: { title: titles.soop } } });
    }
    if (path === '/soop/broad/info/update') {
      if (f.get('title') === 'refused') return json(200, { result: -1, msg: 'no' });
      titles.soop = f.get('title');
      return json(200, { result: 1, msg: 'ok' });
    }
    json(404, {});
  });
});

let app;
try {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  app = await launch(data, { args: ['--dev-template', '--account-test-base', `http://127.0.0.1:${mock.address().port}`] });
  const until = async (fn, ms = 10000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await fn()) return true;
    return false;
  };
  const presets = async () => (await app.req('config.list')).items.streamPreset;
  const [first] = await presets();
  const serverOf = async () => (await presets()).find((p) => p.id === first.id).service.settings.server;
  const ask = (cmd, params) => app.raw(cmd, params);

  for (const platform of ['chzzk', 'soop']) {
    const get = () => app.req('account.linkGet', { platform });
    const start = await get();
    check(`${platform}: not linked at first, callback address shown`, !start.connected && !start.hasClient && start.redirectUri.startsWith('http://localhost:4762'), start.redirectUri.slice(0, 31));
    check(`${platform}: sign-in without an application is refused`, (await ask('account.linkConnect', { platform })).ok === false);
    await app.req('account.linkSetClient', { platform, clientId: CLIENT, clientSecret: SECRET, partner: platform === 'soop' ? 'TestPartner' : '' });

    const signIn = async (wrongFirst) => {
      await app.evaluate(`(() => { window.__c = window.__wp('account.linkConnect', { platform: '${platform}' }); return true; })()`);
      let pending = '';
      await until(async () => (pending = (await get()).pendingUrl));
      if (platform === 'chzzk') {
        if (wrongFirst) check('chzzk: a callback with another state is ignored', (await fetch(`${start.redirectUri}?code=x&state=other`)).status === 404);
        await fetch(pending);
      } else {
        if (wrongFirst) check('soop: a callback without the secret path is ignored', (await fetch('http://localhost:47622/callback?code=x')).status === 404);
        await fetch(`${start.redirectUri}?code=c2`);
      }
      return (await app.evaluate('window.__c')).result?.connected === true;
    };
    check(`${platform}: linked`, await signIn(true));

    const before = await serverOf();
    const applied = await app.req('account.linkApply', { platform, presetId: first.id });
    if (platform === 'chzzk') check('chzzk: key stored, hand-typed server kept', applied.server === '' && (await serverOf()) === before);
    else check('soop: server and key applied', applied.server === SOOP_SERVER && (await serverOf()) === SOOP_SERVER && seen.partner === 'TestPartner', seen.partner);
    check(`${platform}: a key is stored for the channel`, (await app.req('config.list')).secrets.some((s) => s.id === first.id));

    check(`${platform}: title read`, (await app.req('account.linkTitle', { platform })).title === 'first title');
    await app.req('account.linkSetTitle', { platform, title: '새 방송 제목' });
    check(`${platform}: title changed`, titles[platform] === '새 방송 제목' && (await app.req('account.linkTitle', { platform })).title === '새 방송 제목');
    if (platform === 'soop') check('soop: a refusal in the body is an error', (await ask('account.linkSetTitle', { platform, title: 'refused' })).ok === false);

    await app.req('account.linkDisconnect', { platform });
    await sleep(500);
    check(`${platform}: unlinked`, (await get()).connected === false && (await ask('account.linkTitle', { platform })).ok === false);
    if (platform === 'chzzk') check('chzzk: the grant was revoked at the service', seen.revoked === 1);
  }
  check('each refresh token was used once', !seen.reused && seen.used.size > 3, `${seen.used.size}`);
  const log = readFileSync(`${data}/logs/desktop.log`, 'utf8');
  check('no secret, key or token in the log', ![SECRET, CLIENT, KEYS.chzzk, KEYS.soop, refresh].some((s) => log.includes(s)));
  for (const platform of ['chzzk', 'soop']) await app.req('account.linkSetClient', { platform, clientId: '', clientSecret: '' });
  check('applications forgotten', !(await app.req('account.linkGet', { platform: 'soop' })).hasClient);
  check('closes normally', (await app.quit()) === 0);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  mock.close();
  if (app) purgeKeys(data);
  console.log(`CYCLE5_LINK passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
