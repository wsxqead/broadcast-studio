// Cycle 5, part B: the YouTube account link against a made-up service on this computer (OUT-04), the service
// limits in the server list (OUT-03), the chat dock of a broadcast, and what a PC without VLC or NVIDIA's SDK shows (SRC-10/23).
// Nothing leaves this computer; the test stands in for the browser.
// Usage: node features-b.mjs <new workdir>   Env: BS_PREVIEW
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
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

// Made-up values; each must stay out of the page, the log and the settings files.
const secret = { client: 'test-client-id-c5', clientSecret: 'test-client-secret-c5', access: `at-${randomBytes(9).toString('hex')}`, refresh: `rt-${randomBytes(9).toString('hex')}`, key: `key-${randomBytes(9).toString('hex')}` };
const seen = { challenge: '', verifierOk: false, state: '', put: null, revoked: false, tokenGrants: [] };
let denyRefresh = false;
const mock = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === '/auth') {
      seen.challenge = url.searchParams.get('code_challenge');
      seen.state = url.searchParams.get('state');
      const back = url.searchParams.get('redirect_uri');
      res.writeHead(302, { location: `${back}/?code=code-c5&state=${seen.state}` });
      return res.end();
    }
    const form = new URLSearchParams(body);
    if (url.pathname === '/token') {
      seen.tokenGrants.push(form.get('grant_type'));
      if (form.get('client_id') !== secret.client || form.get('client_secret') !== secret.clientSecret) return json(401, {});
      if (form.get('grant_type') === 'authorization_code') {
        seen.verifierOk = createHash('sha256').update(form.get('code_verifier')).digest('base64url') === seen.challenge && form.get('code') === 'code-c5';
        return json(200, { access_token: secret.access, refresh_token: secret.refresh });
      }
      if (denyRefresh || form.get('refresh_token') !== secret.refresh) return json(400, { error: 'invalid_grant' });
      return json(200, { access_token: secret.access });
    }
    if (url.pathname === '/revoke') {
      seen.revoked = form.get('token') === secret.refresh;
      return json(200, {});
    }
    if (req.headers.authorization !== `Bearer ${secret.access}`) return json(401, {});
    if (url.pathname === '/youtube/v3/liveStreams')
      return json(200, { items: [{ id: 's1', cdn: { ingestionType: 'rtmp', ingestionInfo: { rtmpsIngestionAddress: 'rtmps://a.rtmps.example.invalid/live2', streamName: secret.key } } }] });
    if (url.pathname === '/youtube/v3/liveBroadcasts' && req.method === 'GET')
      return json(200, { items: [
        { id: 'b1', snippet: { title: '예정 방송', description: '설명', scheduledStartTime: '2027-01-01T00:00:00Z' }, status: { lifeCycleStatus: 'ready' } },
        { id: 'b0', snippet: { title: '끝난 방송' }, status: { lifeCycleStatus: 'complete' } },
      ] });
    if (url.pathname === '/youtube/v3/liveBroadcasts' && req.method === 'PUT') {
      seen.put = JSON.parse(body);
      return json(200, seen.put);
    }
    json(404, {});
  });
});

/** Every file under a folder, as one text. */
// The web view removes its own temporary files while we read: a file that is gone holds nothing.
const allText = (dir) => readdirSync(dir).map((n) => `${dir}/${n}`).map((p) => {
  try {
    return statSync(p).isDirectory() ? allText(p) : /\.(json|log|ini|txt)$/.test(p) ? readFileSync(p, 'utf8') : '';
  } catch (e) {
    if (e.code === 'ENOENT') return '';
    throw e;
  }
}).join('\n');

let app;
try {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${mock.address().port}`;
  // YouTube is made unreachable for the web views, so the chat dock this opens loads nothing from outside.
  app = await launch(data, { args: ['--dev-template', '--account-test-base', base], browserArgs: '--host-resolver-rules="MAP www.youtube.com 127.0.0.1:9"' });
  const answers = [];
  const call = async (cmd, params) => {
    const m = await app.raw(cmd, params);
    answers.push(JSON.stringify(m));
    return m;
  };

  // ---- OUT-03: the limits come with the service list
  const services = (await app.req('service.list')).services;
  const youtube = services.find((s) => s.name.startsWith('YouTube'));
  check('the service list carries each service\'s limits', youtube?.keyintSec === 2 && youtube.maxVideoKbps > 0 && youtube.maxAudioKbps > 0, JSON.stringify({ n: youtube?.name, k: youtube?.keyintSec, v: youtube?.maxVideoKbps, a: youtube?.maxAudioKbps }));

  // ---- SRC-10 / SRC-23 without VLC and without NVIDIA's SDK
  const vlcHere = existsSync('C:/Program Files/VideoLAN/VLC/libvlc.dll');
  const playlist = (await app.req('source.types')).types.find((t) => t.category === 'playlist');
  check(vlcHere ? 'VLC playlist is offered' : 'without VLC the playlist source is not available', vlcHere ? playlist?.available === true : !playlist?.available, JSON.stringify(playlist ?? null));
  const sceneId = (await app.req('scene.list')).currentSceneId;
  const color = (await app.req('source.list', { sceneId })).items[0];
  const types = (await app.req('filter.list', { sourceId: color.sourceId })).types.map((t) => t.id);
  check('NVIDIA effects are not listed without the SDK', !types.some((t) => t.startsWith('nv_')), types.join(' '));

  // ---- OUT-04
  const preset = (await app.req('config.list')).items.streamPreset[0];
  let status = (await call('account.get')).result;
  check('starts unconnected', status.hasClient === false && status.connected === false);
  check('connecting without a client is refused', (await call('account.connect')).error?.message === 'account_no_client|');
  status = (await call('account.setClient', { clientId: secret.client, clientSecret: secret.clientSecret })).result;
  check('the client is stored', status.hasClient === true);
  await app.evaluate(`(() => { window.__acc = window.__wp('account.connect', {}); return true; })()`);
  let pending = '';
  for (let i = 0; i < 50 && !pending; i++) {
    await sleep(200);
    pending = (await call('account.get')).result.pendingUrl;
  }
  check('the sign-in page asks with PKCE and a loopback return', /code_challenge_method=S256/.test(pending) && /redirect_uri=http%3A%2F%2F127\.0\.0\.1%3A\d+/.test(pending), pending.split('?')[0]);
  check('a second request while waiting is refused', (await call('account.broadcasts')).error?.message === 'account_busy|');
  const redirect = new URL(pending).searchParams.get('redirect_uri');
  check('a return without our state is ignored', (await fetch(`${redirect}/?code=evil&state=wrong`)).status === 404);
  await fetch(pending); // the "browser": follows the redirect back to the program
  const connected = await app.evaluate('window.__acc');
  answers.push(JSON.stringify(connected));
  check('connected after the browser returns', connected.ok && connected.result.connected === true && seen.verifierOk, JSON.stringify(connected.error ?? null));

  const list = await call('account.broadcasts');
  check('upcoming broadcasts are listed, finished ones not', list.result?.broadcasts.length === 1 && list.result.broadcasts[0].title === '예정 방송', JSON.stringify(list.result ?? list.error));
  const saved = await call('account.setBroadcast', { broadcastId: 'b1', title: '새 제목', description: '설명', scheduledStartTime: '2027-01-01T00:00:00Z' });
  check('the title is changed and the rest kept', saved.ok && seen.put?.snippet.title === '새 제목' && seen.put.snippet.description === '설명' && seen.put.snippet.scheduledStartTime === '2027-01-01T00:00:00Z', JSON.stringify(seen.put));
  // The chat dock, through the channel's account panel.
  const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
  const until = async (f) => {
    for (let i = 0; i < 40; i++) {
      if (await f()) return true;
      await sleep(200);
    }
    return false;
  };
  await app.evaluate(`localStorage.setItem('feature.accountLink', 'on')`); // account screens are hidden in the release build
  const docks = async () => (await app.req('dock.list')).docks;
  await app.req('config.update', { kind: 'streamPreset', id: preset.id, data: { service: { ...preset.service, adapter: 'youtube' } } });
  await app.evaluate(`(async () => { for (const b of document.querySelectorAll('.topbar button')) { b.click(); await new Promise((r) => setTimeout(r, 150));
    const item = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.includes('프로필·프리셋 관리…'));
    if (item) { item.click(); return; } b.click(); await new Promise((r) => setTimeout(r, 80)); } })()`);
  await until(() => app.evaluate(`!!${q('[data-testid=config-manager]')}`));
  await app.evaluate(`[...document.querySelectorAll('[role=dialog] button, [role=dialog] [role=tab]')].find((b) => b.textContent.trim().startsWith('송출 대상'))?.click()`);
  await sleep(500);
  await app.evaluate(`[...document.querySelectorAll('[data-testid=config-manager] .list__item')].find((b) => b.textContent.includes(${JSON.stringify(preset.name)}))?.click()`);
  check('the connected channel offers its broadcasts', await until(() => app.evaluate(`!!${q('[data-testid=yt-broadcasts]')}`)));
  await app.evaluate(`${q('[data-testid=yt-broadcasts]')}.click()`);
  await until(() => app.evaluate(`!!${q('[data-testid=yt-chat-dock]')}`));
  await app.evaluate(`${q('[data-testid=yt-chat-dock]')}.click()`);
  await until(async () => (await docks()).length > 0);
  const first = await docks();
  check('the chat of the picked broadcast opens in a dock', first.length === 1 && first[0].url === 'https://www.youtube.com/live_chat?is_popout=1&v=b1' && first[0].visible && first[0].muted, JSON.stringify(first.map((d) => [d.name, d.url, d.visible])));
  await app.req('dock.update', { id: first[0].id, url: 'https://www.youtube.com/live_chat?is_popout=1&v=old', visible: false });
  await sleep(500);
  await app.evaluate(`${q('[data-testid=yt-chat-dock]')}.click()`);
  await until(async () => (await docks())[0].visible);
  const again = await docks();
  check('the next time the same dock is used', again.length === 1 && again[0].id === first[0].id && again[0].url.endsWith('v=b1') && again[0].visible, JSON.stringify(again.map((d) => [d.url, d.visible])));
  await app.req('dock.remove', { id: first[0].id });
  await app.evaluate(`[...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent.trim() === '닫기')?.click()`);

  const applied = await call('account.apply', { presetId: preset.id });
  const after = (await app.req('config.list')).items.streamPreset.find((p) => p.id === preset.id);
  check('the server goes into the channel', applied.result?.server === 'rtmps://a.rtmps.example.invalid/live2' && after.service.settings.server === applied.result.server, JSON.stringify(applied.error ?? after.service.settings.server));
  check('and a stream key is stored for it', (await app.req('config.list')).secrets.some((s) => s.id === preset.id));
  check('applying to an unknown channel is refused', (await call('account.apply', { presetId: 'none' })).error?.code === 'not_found');

  denyRefresh = true;
  check('a withdrawn grant asks to sign in again', (await call('account.broadcasts')).error?.message === 'account_signin|');
  denyRefresh = false;
  const gone = await call('account.disconnect');
  check('disconnect revokes and forgets', gone.ok && seen.revoked && (await call('account.get')).result.connected === false, JSON.stringify(gone.error ?? gone.result));
  status = (await call('account.setClient', { clientId: '', clientSecret: '' })).result;
  check('the client can be removed', status.hasClient === false);

  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
  // The client id is part of the sign-in address, which the test (and only the test) is given as pendingUrl.
  const everything = allText(data) + answers.filter((a) => !a.includes('response_type=code')).join('\n');
  const leaked = Object.entries(secret).filter(([, v]) => everything.includes(v)).map(([k]) => k);
  check('no id, secret, token or key in answers, logs or settings files', leaked.length === 0, leaked.join(' '));
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  mock.closeAllConnections?.();
  mock.close();
  purgeKeys(data);
  console.log(`CYCLE5_B passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
