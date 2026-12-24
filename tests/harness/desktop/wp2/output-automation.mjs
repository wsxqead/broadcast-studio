// Recording and replay buffer starting with the stream, stream timer, IP family option and HLS recording.
// Streams only to a local MediaMTX. Usage: node output-automation.mjs <new workdir>
// Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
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
writeFileSync(`${work}/mediamtx.yml`, 'logLevel: warn\nrtsp: no\nhls: no\nwebrtc: no\nsrt: no\nrtmp: yes\nrtmpAddress: 127.0.0.1:1935\npaths:\n  all_others:\n');
const server = spawn(process.env.BS_MEDIAMTX_EXE, [`${work}/mediamtx.yml`], { stdio: 'ignore', cwd: work }); // it writes its certificates where it runs
const until = async (fn, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (await fn()) return true;
  return false;
};

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const cfg = await app.req('config.list');
  const profile = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
  const made = await app.req('config.create', { kind: 'streamPreset', addToProfileId: profile.id, data: { name: 'local', service: { adapter: 'custom-rtmp', settings: { server: 'rtmp://127.0.0.1:1935/live' } } } });
  await app.req('secret.set', { presetId: made.id, value: 'bs-auto-key' });
  const list = async () => app.req('output.list');
  const out = async () => (await list()).outputs.find((o) => o.id === made.id);

  const bad = await app.raw('config.update', { kind: 'streamPreset', id: made.id, data: { network: { bindIp: 'example.com' } } });
  check('a host name is refused as the local address', !bad.ok, JSON.stringify(bad.error));
  await app.req('config.update', { kind: 'streamPreset', id: made.id, data: { network: { ipFamily: 'IPv4', bindIp: '127.0.0.1' } } });
  await app.req('settings.set', { autoRecord: true, autoReplay: true, streamTimerMinutes: 1 });
  const s = await app.req('settings.get');
  check('the automation settings are kept', s.autoRecord === true && s.autoReplay === true && s.streamTimerMinutes === 1 && s.confirmStreamStart === false, JSON.stringify(s));
  await sleep(1500);
  await app.req('output.start', { id: made.id });
  check('streams over IPv4 from the given address', await until(async () => (await out()).state === 'Streaming', 20000), (await out()).state);
  check('recording starts with the stream', await until(async () => (await list()).recording.state === 'Streaming', 10000), (await list()).recording.state);
  check('the replay buffer starts with the stream', await until(async () => (await list()).replay.state === 'Streaming', 10000), (await list()).replay.state);
  check('the timer stops the stream after a minute', await until(async () => (await out()).state === 'Idle', 75000), (await out()).state);
  check('the recording it started stops with it', await until(async () => (await list()).recording.state === 'Idle', 15000), (await list()).recording.state);
  await app.req('replay.stop');
  await until(async () => (await list()).replay.state === 'Idle', 15000);
  await sleep(1000);
  await app.req('settings.set', { autoRecord: false, autoReplay: false, streamTimerMinutes: 0 });

  const preset = profile.recordingPresetId;
  await app.req('config.update', { kind: 'recordingPreset', id: preset, data: { container: 'hls' } });
  await sleep(1000);
  const before = new Set(readdirSync(`${data}/recordings`));
  await app.req('recording.start');
  await until(async () => (await list()).recording.state === 'Streaming', 10000);
  await sleep(5000);
  await app.req('recording.stop');
  await until(async () => (await list()).recording.state === 'Idle', 15000);
  await sleep(500);
  const files = readdirSync(`${data}/recordings`).filter((f) => !before.has(f));
  const playlist = files.find((f) => f.endsWith('.m3u8'));
  const info = playlist ? JSON.parse(spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', `${data}/recordings/${playlist}`], { encoding: 'utf8' }).stdout || '{}') : {};
  const codecs = (info.streams ?? []).map((x) => x.codec_name).sort().join();
  check('records an HLS playlist with segments that plays', !!playlist && files.some((f) => f.endsWith('.ts')) && codecs === 'aac,h264', `${files.join()} ${codecs}`);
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
  console.log(`OUTPUTAUTOMATION passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
