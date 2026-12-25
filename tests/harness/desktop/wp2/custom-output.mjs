// WP2 REC-11: custom FFmpeg output. Local files and 127.0.0.1 only.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
const bin = process.env.BS_FFMPEG_BIN;
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const until = async (fn, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (await fn()) return true;
  return false;
};
const app = await launch(data, { args: ['--dev-template'] });
for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
const out = `${work}/out`;

const get = async () => (await app.raw('custom.get', {})).result;
const base = (await get()).settings;
const save = (over) => app.raw('custom.save', { settings: { ...base, folder: out, ...over } });
const probe = (file) =>
  spawnSync(join(bin, 'ffprobe.exe'), ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file], { encoding: 'utf8' })
    .stdout.trim().split(/\s+/).join(',');
async function runFor(ms) {
  const started = await app.raw('custom.start', {});
  if (!started.ok) return started;
  await sleep(ms);
  const mid = await get();
  await app.raw('custom.stop', {});
  await until(async () => ['idle', 'failed'].includes((await get()).state), 20000);
  return { ok: true, mid, end: await get() };
}

await sleep(2000);

// Refused settings: each names its field and changes nothing.
const refused = [
  ['an option naming files', { muxerOptions: [{ key: 'hls_segment_filename', value: 'x%d.ts' }] }],
  ['a file inside x264-params', { videoOptions: [{ key: 'x264-params', value: 'keyint=60:stats=a.log' }] }],
  ['an address as an option value', { muxerOptions: [{ key: 'comment', value: 'file://c:/x' }] }],
  ['a plain secret option', { muxerOptions: [{ key: 'passphrase', value: 'plain-secret-123' }] }],
  ['the tee muxer', { format: 'tee' }],
  ['a file: address', { target: 'network', url: 'file:///c:/windows/x' }],
  ['user info in the address', { target: 'network', url: 'rtmp://user:pw@127.0.0.1/live' }],
  ['a path in the name', { name: '..\\evil' }],
  ['a relative folder', { folder: 'relative/dir' }],
  ['a DASH option naming a file', { format: 'dash', muxerOptions: [{ key: 'hls_master_name', value: '../../x.txt' }] }],
  ['a listening address', { target: 'network', url: 'tcp://0.0.0.0:18033?listen=1' }],
  ['a space in a codec option', { videoOptions: [{ key: 'profile', value: 'a b' }] }],
];
for (const [label, over] of refused) {
  const r = await save(over);
  check(`refused: ${label}`, !r.ok, JSON.stringify(r.error?.message ?? r.result?.settings));
}

await save({ name: 'take', format: 'matroska', muxerOptions: [{ key: 'title', value: 'a b=c; -y & calc' }] });
const one = await runFor(3500);
check('a file output runs', one.ok && one.mid.state === 'running' && one.mid.bytes > 0, JSON.stringify(one.mid?.state ?? one.error));
check('it ends idle', one.end?.state === 'idle', `${one.end?.state} ${one.end?.error}`);
const first = one.end?.address ?? '';
check('h264 + aac in mkv', probe(first) === 'h264,aac', probe(first));
const size = statSync(first).size;
const two = await runFor(1500);
check('a second run never overwrites', two.ok && two.end.address !== first && statSync(first).size === size, two.end?.address);

await save({ name: 'hls', format: 'hls', muxerOptions: [{ key: 'hls_time', value: '1' }] });
const hls = await runFor(4000);
const dir = hls.end?.address?.replace(/\/[^/]+$/, '') ?? '';
check('HLS goes into its own folder', !!dir && readdirSync(dir).some((f) => f.endsWith('.ts')) && dir !== out, dir);

await save({ name: 'opus', format: 'webm', videoEncoder: 'libsvtav1', audioEncoder: 'libopus', videoOptions: [{ key: 'preset', value: '12' }] });
const webm = await runFor(3500);
check('av1 + opus in webm', webm.ok && /av1,opus/.test(probe(webm.end.address)), `${webm.end?.state} ${webm.end?.error} ${webm.end && probe(webm.end.address)}`);

await save({ name: 'bad', format: 'matroska', videoEncoder: 'no_such_encoder', videoOptions: [], muxerOptions: [] });
const bad = await runFor(500);
check('an unknown encoder ends as failed with a reason', bad.ok && bad.end.state === 'failed' && !!bad.end.error && (await app.raw('engine.getState', {})).ok, `${bad.end?.state} ${bad.end?.error}`);

await save({ name: 'params', format: 'matroska', videoEncoder: 'libx264', videoOptions: [{ key: 'x264-params', value: 'keyint=30:bframes=0' }], muxerOptions: [] });
const par = await runFor(3000);
const frames = spawnSync(`${bin}/ffprobe.exe`, ['-v', 'error', '-select_streams', 'v', '-show_entries', 'frame=pict_type', '-of', 'csv=p=0', par.end.address], { encoding: 'utf8' }).stdout;
check('codec options reach the encoder (no B frames)', frames.includes('P') && !frames.includes('B'), frames.slice(0, 20).replace(/\s+/g, ''));

// Stopping while it is still connecting (nobody answers) ends it.
await save({ target: 'network', url: 'srt://127.0.0.1:18039', format: 'mpegts', videoOptions: [] });
await app.raw('custom.start', {});
await app.raw('custom.stop', {});
check('a stop while connecting ends the output', await until(async () => ['idle', 'failed'].includes((await get()).state), 30000), (await get()).state);
await save({ target: 'file', videoOptions: [] });

// Network: SRT to a local listener, the passphrase as {key}.
const secret = 'bs-custom-secretpass';
const received = join(work, 'srt.ts');
await save({ target: 'network', url: 'srt://127.0.0.1:18032?passphrase={key}', format: 'mpegts', videoEncoder: 'libx264' });
const noKey = await app.raw('custom.start', {});
check('{key} without a stored secret is refused', !noKey.ok && /custom_no_key/.test(noKey.error.message), JSON.stringify(noKey.error));
const stored = await app.raw('custom.setKey', { value: secret });
check('the secret is stored and not returned', stored.ok && stored.result.hasKey && !JSON.stringify(stored.result).includes(secret));
const listener = spawn(join(bin, 'ffmpeg.exe'), ['-v', 'error', '-y', '-i', `srt://127.0.0.1:18032?mode=listener&passphrase=${secret}`, '-t', '2', '-c', 'copy', received], { cwd: work });
await sleep(800);
const net = await runFor(5000);
await until(async () => listener.exitCode !== null, 15000).catch(() => listener.kill());
check('SRT with a passphrase arrives', net.ok && /h264/.test(probe(received)), `${net.end?.state} ${net.end?.error} ${probe(received)}`);
check('the address shown has no secret', !!net.end && net.end.address.includes('{key}') && !JSON.stringify(net).includes(secret));

await app.raw('custom.setKey', { value: '' });
await app.quit();
await sleep(1500);
const logs = readFileSync(`${data}/logs/desktop.log`, 'utf8');
check('no secret in the log', !logs.includes(secret));
const app_json = readdirSync(data, { recursive: true }).filter((f) => String(f).endsWith('.json'));
check('no secret in any settings file', app_json.every((f) => !readFileSync(join(data, String(f)), 'utf8').includes(secret)));
purgeKeys(data);
console.log(`CUSTOMOUTPUT passed=${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
