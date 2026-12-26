// WP2 outputs: VOD audio track (OUT-16), IPv6 (OUT-09), HLS and RIST upload (OUT-12), WHIP simulcast (OUT-13).
// Local receivers only, fake keys. RTMP goes to a real server (MediaMTX); HLS to a plain HTTP server that keeps
// the files; RIST and the simulcast offer are only looked at on the wire (no receiver that understands them).
// Usage: node stream-more.mjs <new workdir>  Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createSocket } from 'node:dgram';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const hls = `${work}/hls`;
mkdirSync(hls, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
writeFileSync(
  `${work}/mediamtx.yml`,
  'logLevel: warn\nrtsp: yes\nrtspAddress: 127.0.0.1:8554\nrtspTransports: [tcp]\nhls: no\nrtmp: yes\nrtmpAddress: "[::1]:1937"\nsrt: no\nwebrtc: no\npaths:\n  all_others:\n',
);
const mtx = spawn(process.env.BS_MEDIAMTX_EXE, [`${work}/mediamtx.yml`], { stdio: 'ignore', cwd: work });

const puts = [];
const web = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const name = new URL(req.url, 'http://x').searchParams.get('file') ?? '';
    puts.push({ method: req.method, url: req.url });
    if (/^[\w.-]+$/.test(name)) writeFileSync(`${hls}/${name}`, Buffer.concat(chunks));
    res.writeHead(200).end();
  });
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));

const udp = createSocket('udp4');
const rist = { packets: 0, ts: 0 };
udp.on('message', (m) => {
  rist.packets++;
  for (let i = 0; i + 188 < m.length; i++)
    if (m[i] === 0x47 && m[i + 188] === 0x47) {
      rist.ts++;
      break;
    }
});
await new Promise((r) => udp.bind(9710, '127.0.0.1', r));

const offers = [];
const whip = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.method === 'POST') offers.push(body);
    res.writeHead(400).end();
  });
});
await new Promise((r) => whip.listen(0, '127.0.0.1', r));

const until = async (fn, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (await fn()) return true;
  return false;
};
const streams = (input, extra = []) =>
  JSON.parse(spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', ...extra, '-show_streams', '-of', 'json', input], { encoding: 'utf8', timeout: 20000 }).stdout || '{}').streams ?? [];
const codecs = (list) => list.map((s) => s.codec_name).sort().join();

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const cfg = await app.req('config.list');
  const profile = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
  const create = async (name, server, key, more = {}) => {
    const data_ = { name, service: { adapter: 'custom-rtmp', settings: { server } }, video: { width: 640, height: 360, bitrateKbps: 1500, keyintSec: 2, ...(more.video ?? {}) }, ...(more.rest ?? {}) };
    const made = await app.req('config.create', { kind: 'streamPreset', addToProfileId: profile.id, data: data_ });
    await app.req('secret.set', { presetId: made.id, value: key });
    await sleep(1500);
    return made.id;
  };
  const out = async (id) => (await app.req('output.list')).outputs.find((o) => o.id === id);
  const start = async (id) => {
    await app.req('output.start', { id });
    return until(async () => (await out(id)).state === 'Streaming', 20000);
  };
  const stop = async (id) => {
    await app.raw('output.stop', { id });
    await until(async () => ['Idle', 'Failed'].includes((await out(id)).state), 30000);
    await sleep(1000);
  };

  // IPv6 and the VOD track, to a real RTMP server on [::1]
  const plain = await create('v6', 'rtmp://[::1]:1937/live', 'bs-v6-secretkey', { rest: { network: { ipFamily: 'IPv6' } } });
  check('RTMP over IPv6 starts', await start(plain), JSON.stringify((await out(plain)).lastError));
  await sleep(5000);
  let got = streams('rtsp://127.0.0.1:8554/live/bs-v6-secretkey', ['-rtsp_transport', 'tcp']);
  check('the server receives it, one audio track', codecs(got) === 'aac,h264', codecs(got));
  await stop(plain);
  const vod = await create('vod', 'rtmp://[::1]:1937/live', 'bs-vod-secretkey', { rest: { audio: { bitrateKbps: 160, track: 1, vodTrack: 2 } } });
  check('a channel with a VOD track starts', await start(vod), JSON.stringify((await out(vod)).lastError));
  await sleep(5000);
  got = streams('rtsp://127.0.0.1:8554/live/bs-vod-secretkey', ['-rtsp_transport', 'tcp']);
  check('the server receives two audio tracks', codecs(got) === 'aac,aac,h264', codecs(got));
  await stop(vod);

  // HLS upload
  const port = web.address().port;
  const bad = await app.raw('config.create', { kind: 'streamPreset', data: { name: 'q', service: { adapter: 'custom-rtmp', settings: { server: `http://127.0.0.1:${port}/up?cid=typedkey&file=out.m3u8` } }, video: { width: 640, height: 360 } } });
  check('a key typed into the address is refused', !bad.ok, JSON.stringify(bad.error));
  const h = await create('hls', `http://127.0.0.1:${port}/up?cid={stream_key}&file=out.m3u8`, 'bs-hls-secretkey');
  check('HLS starts', await start(h), JSON.stringify((await out(h)).lastError));
  await sleep(10000);
  await stop(h);
  const files = readdirSync(hls);
  const ts = files.filter((f) => f.endsWith('.ts'));
  check('the server receives a playlist and segments by PUT', files.includes('out.m3u8') && ts.length >= 2 && puts.every((p) => p.method === 'PUT'), files.join());
  check('the key is put into the address', puts.some((p) => p.url.includes('cid=bs-hls-secretkey')));
  const seg = ts.length ? codecs(streams(`${hls}/${ts.sort()[0]}`)) : '';
  check('a segment holds H.264 and AAC', seg === 'aac,h264', seg);

  // RIST: what leaves this computer's socket
  const r = await create('rist', 'rist://127.0.0.1:9710', 'bs-rist-unused');
  const up = await start(r);
  await sleep(5000);
  await stop(r);
  check('RIST sends MPEG-TS over UDP (wire only, no RIST receiver)', up && rist.ts > 50, `${rist.packets} packets, ${rist.ts} with TS`);

  // WHIP simulcast: the offer the server gets
  const w = await create('sim', `http://127.0.0.1:${whip.address().port}/whip`, 'bs-sim-secretkey', { video: { simulcastLayers: 3, width: 1280, height: 720, bitrateKbps: 3000 } });
  await app.req('output.start', { id: w });
  await until(async () => offers.length > 0, 20000);
  await stop(w);
  const rids = [...(offers[0] ?? '').matchAll(/^a=rid:(\S+) send/gm)].map((m) => m[1]);
  check('the WHIP offer carries three simulcast layers (offer only)', /^a=simulcast:send/m.test(offers[0] ?? '') && rids.length === 3, rids.join());

  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
  const logs = (dir) => readdirSync(dir, { withFileTypes: true, recursive: true }).filter((f) => f.isFile() && /\.(log|txt)$/.test(f.name)).map((f) => readFileSync(`${f.parentPath}/${f.name}`, 'utf8')).join('\n');
  const text = logs(data);
  check('no key appears in the logs', !/secretkey/.test(text));
  check('three layer encoders were made', (text.match(/encoder created: ms_video.*(852x480|426x240)/g) ?? []).length >= 2);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  mtx.kill();
  web.close();
  whip.close();
  udp.close();
  await sleep(500);
  purgeKeys(data);
  if (!fail) rmSync(hls, { recursive: true, force: true });
  console.log(`STREAMMORE passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
