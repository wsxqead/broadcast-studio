// SRT and WHIP output, to a local MediaMTX only; the key never reaches the log.
// Usage: node stream-protocols.mjs <new workdir>  Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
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
writeFileSync(
  `${work}/mediamtx.yml`,
  'logLevel: warn\nrtsp: yes\nrtspAddress: 127.0.0.1:8554\nrtspTransports: [tcp]\nhls: no\nrtmp: no\nsrt: yes\nsrtAddress: 127.0.0.1:8890\nwebrtc: yes\nwebrtcAddress: 127.0.0.1:8889\nwebrtcLocalUDPAddress: 127.0.0.1:8189\nwebrtcIPsFromInterfaces: no\nwebrtcAdditionalHosts: [127.0.0.1]\npaths:\n  live/enc:\n    srtPublishPassphrase: bs-pass-secretkey\n  all_others:\n',
);
const server = spawn(process.env.BS_MEDIAMTX_EXE, [`${work}/mediamtx.yml`], { stdio: 'ignore', cwd: work }); // it writes its certificates where it runs
const until = async (fn, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (await fn()) return true;
  return false;
};
const probe = (path) =>
  (JSON.parse(spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-rtsp_transport', 'tcp', '-show_streams', '-of', 'json', `rtsp://127.0.0.1:8554/${path}`], { encoding: 'utf8', timeout: 20000 }).stdout || '{}').streams ?? [])
    .map((s) => s.codec_name)
    .sort()
    .join();

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const cfg = await app.req('config.list');
  const profile = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
  const create = async (name, server_, key) => {
    const made = await app.req('config.create', { kind: 'streamPreset', addToProfileId: profile.id, data: { name, service: { adapter: 'custom-rtmp', settings: { server: server_ } }, video: { width: 640, height: 360, bitrateKbps: 1500 } } });
    await app.req('secret.set', { presetId: made.id, value: key });
    return made.id;
  };
  const out = async (id) => (await app.req('output.list')).outputs.find((o) => o.id === id);
  for (const [name, address, key, path, expected] of [
    ['srt', 'Srt://127.0.0.1:8890', 'publish:live/bs-srt-secretkey', 'live/bs-srt-secretkey', 'aac,h264'],
    ['whip', 'Http://127.0.0.1:8889/live/whiptest/whip', 'bs-whip-secretkey', 'live/whiptest', 'h264,opus'],
  ]) {
    const id = await create(name, address, key);
    await sleep(1500);
    await app.req('output.start', { id });
    const live = await until(async () => (await out(id)).state === 'Streaming', 20000);
    check(`${name} starts`, live, JSON.stringify([(await out(id)).state, (await out(id)).lastError]));
    await sleep(5000);
    const got = probe(path);
    check(`the server receives ${name}`, got === expected, got);
    await app.req('output.stop', { id });
    check(`${name} stops`, await until(async () => (await out(id)).state === 'Idle', 20000), (await out(id)).state);
    await sleep(1000);
  }
  // SRT with a passphrase: the server refuses the channel without it and takes it with it
  const enc = await create('srtenc', 'srt://127.0.0.1:8890', 'publish:live/enc');
  await sleep(1500);
  await app.req('output.start', { id: enc });
  await sleep(5000);
  check('without the passphrase the server takes nothing', probe('live/enc') === '', probe('live/enc'));
  await app.raw('output.stop', { id: enc }); // it may already have given up
  await until(async () => ['Idle', 'Failed'].includes((await out(enc)).state), 30000);
  await sleep(1500);
  await app.req('secret.set', { presetId: enc, kind: 'password', value: 'bs-pass-secretkey' });
  check('the password is listed as saved, not returned', (await app.req('config.list')).passwords.some((p) => p.id === enc));
  await sleep(1500);
  await app.req('output.start', { id: enc });
  await until(async () => (await out(enc)).state === 'Streaming', 20000);
  await sleep(5000);
  check('with the passphrase it is received', probe('live/enc') === 'aac,h264', probe('live/enc'));
  await app.req('output.stop', { id: enc });
  await until(async () => (await out(enc)).state === 'Idle', 20000);
  await sleep(1000);
  // WHIP redirects: the token stays with the typed origin.
  const seen = { first: [], other: [] };
  const other = createServer((q, r) => { seen.other.push(q.headers.authorization ?? ''); r.writeHead(500).end(); });
  const first = createServer((q, r) => {
    seen.first.push([q.url, q.headers.authorization === 'Bearer bs-redirect-secretkey']);
    if (q.url === '/away') r.writeHead(307, { Location: 'http://127.0.0.1:18011/steal' }).end();
    else if (q.url === '/near') r.writeHead(307, { Location: '/near2' }).end();
    else r.writeHead(500).end();
  });
  await new Promise((ok) => other.listen(18011, '127.0.0.1', ok));
  await new Promise((ok) => first.listen(18010, '127.0.0.1', ok));
  for (const path of ['away', 'near']) {
    const id = await create(path, `http://127.0.0.1:18010/${path}`, 'bs-redirect-secretkey');
    await sleep(1500);
    await app.req('output.start', { id });
    await until(async () => ['Failed', 'Idle'].includes((await out(id)).state), 20000);
    await app.raw('output.stop', { id });
    await sleep(1500);
  }
  check('a redirect to another origin is not followed', seen.first.some(([u]) => u === '/away') && seen.other.length === 0, JSON.stringify(seen.other.length));
  check('the same origin keeps the token', seen.first.some(([u, ok]) => u === '/near2' && ok), JSON.stringify(seen.first.map(([u, ok]) => `${u}:${ok}`)));
  first.close();
  other.close();
  const remote = await app.raw('config.create', { kind: 'streamPreset', addToProfileId: profile.id, data: { name: 'plain', service: { adapter: 'custom-rtmp', settings: { server: 'http://example.invalid/whip' } } } });
  check('WHIP without TLS is refused except to this computer', !remote.ok, JSON.stringify(remote.error));
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
  const text = readFileSync(`${data}/logs/desktop.log`, 'utf8');
  check('no key in the log', !text.includes('secretkey'), (text.match(/.*secretkey.*/) ?? [''])[0].slice(0, 80).replace(/secretkey/g, '***'));
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  server.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`STREAMPROTOCOLS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
