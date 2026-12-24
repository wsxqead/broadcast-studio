// HEVC over Enhanced RTMP (to a local MediaMTX only), refusal for services that take H.264 only, a scale
// filter choice, and remuxing a picked file. Usage: node stream-codecs.mjs <new workdir>
// Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const picked = `${work}/picked.flv`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
writeFileSync(`${work}/mediamtx.yml`, 'logLevel: warn\nrtsp: yes\nrtspAddress: 127.0.0.1:8554\nrtspTransports: [tcp]\nhls: no\nwebrtc: no\nsrt: no\nrtmp: yes\nrtmpAddress: 127.0.0.1:1935\npaths:\n  all_others:\n');
const server = spawn(process.env.BS_MEDIAMTX_EXE, [`${work}/mediamtx.yml`], { stdio: 'ignore', cwd: work }); // it writes its certificates where it runs
const until = async (fn, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (await fn()) return true;
  return false;
};
const probe = (input, extra = []) =>
  JSON.parse(spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', ...extra, '-show_streams', '-of', 'json', input], { encoding: 'utf8', timeout: 20000 }).stdout || '{}').streams ?? [];

let app;
try {
  app = await launch(data, { args: ['--dev-template', '--dialog-file', picked.replaceAll('/', '\\')] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const cfg = await app.req('config.list');
  const profile = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
  const made = await app.req('config.create', { kind: 'streamPreset', addToProfileId: profile.id, data: { name: 'hevc', service: { adapter: 'custom-rtmp', settings: { server: 'rtmp://127.0.0.1:1935/live' } }, video: { encoder: 'hevc', width: 1280, height: 720, bitrateKbps: 3000, scaleFilter: 'lanczos' } } });
  await app.req('secret.set', { presetId: made.id, value: 'bs-hevc' });
  const out = async () => (await app.req('output.list')).outputs.find((o) => o.id === made.id);
  await sleep(1500);
  await app.req('output.start', { id: made.id });
  check('an HEVC stream starts', await until(async () => (await out()).state === 'Streaming', 20000), JSON.stringify((await out()).state));
  await sleep(4000);
  const video = probe('rtsp://127.0.0.1:8554/live/bs-hevc', ['-rtsp_transport', 'tcp']).find((s) => s.codec_type === 'video');
  check('the server receives HEVC at the scaled size', video?.codec_name === 'hevc' && video.width === 1280 && video.height === 720, JSON.stringify([video?.codec_name, video?.width, video?.height]));
  await app.req('output.stop', { id: made.id });
  await until(async () => (await out()).state === 'Idle', 15000);
  await sleep(1000);

  const bad = await app.raw('config.update', { kind: 'streamPreset', id: made.id, data: { video: { scaleFilter: 'sharp' } } });
  check('an unknown scale filter is refused', !bad.ok);
  await app.req('config.update', { kind: 'streamPreset', id: made.id, data: { service: { adapter: 'twitch', settings: { server: 'rtmp://127.0.0.1:1935/live' } } } });
  await sleep(1500);
  const refused = await app.raw('output.start', { id: made.id });
  check('a service that takes H.264 only refuses HEVC', !refused.ok && /codec/.test(refused.error.message), JSON.stringify(refused.error ?? refused));

  const recording = async () => (await app.req('output.list')).recording;
  await app.req('config.update', { kind: 'recordingPreset', id: profile.recordingPresetId, data: { container: 'flv' } });
  await sleep(1000);
  await app.req('recording.start');
  await until(async () => (await recording()).state === 'Streaming', 10000);
  await sleep(3000);
  await app.req('recording.stop');
  await until(async () => (await recording()).state === 'Idle', 15000);
  await sleep(500);
  const made2 = readdirSync(`${data}/recordings`).find((f) => f.endsWith('.flv'));
  copyFileSync(`${data}/recordings/${made2}`, picked);
  await app.req('recording.remuxPick');
  const mp4 = picked.replace(/\.flv$/, '.mp4');
  check('a picked file is remuxed to MP4 beside it', await until(() => existsSync(mp4) && probe(mp4).length === 2, 20000), mp4);
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  server.kill();
  await sleep(500);
  purgeKeys(data);
  if (!fail) rmSync(`${data}/recordings`, { recursive: true, force: true }); // test video this run made
  console.log(`STREAMCODECS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
