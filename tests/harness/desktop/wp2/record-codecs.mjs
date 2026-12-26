// Software AV1 and Opus / FLAC / PCM audio in recordings. Usage: node record-codecs.mjs <new workdir>
// Env: BS_PREVIEW, BS_FFMPEG_BIN
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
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
const codecs = (file) =>
  (JSON.parse(spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-show_streams', '-of', 'json', file], { encoding: 'utf8' }).stdout || '{}').streams ?? [])
    .map((s) => s.codec_name)
    .sort()
    .join();

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const cfg = await app.req('config.list');
  const id = cfg.items.profile.find((p) => p.id === cfg.activeProfileId).recordingPresetId;
  const recording = async () => (await app.req('output.list')).recording;
  mkdirSync(`${data}/recordings`, { recursive: true });
  for (const [container, encoder, audio, expected] of [
    ['mkv', 'nvenc', 'opus', 'h264,opus'],
    ['mp4', 'nvenc', 'flac', 'flac,h264'],
    ['mov', 'nvenc', 'pcm', 'h264,pcm_s16le'],
    ['mkv', 'svt_av1', 'aac', 'aac,av1'],
    ['mkv', 'aom_av1', 'aac', 'aac,av1'],
    ['mkv', 'nvenc', 'alac', 'alac,h264'],
    ['mp4', 'nvenc', 'alac', 'alac,h264'],
    ['mov', 'nvenc', 'alac', 'alac,h264'],
    ['mkv', 'nvenc', 'pcm24', 'h264,pcm_s24le'],
    ['mov', 'nvenc', 'pcm24', 'h264,pcm_s24le'],
    ['mkv', 'nvenc', 'pcm32f', 'h264,pcm_f32le'],
    ['mov', 'nvenc', 'pcm32f', 'h264,pcm_f32le'],
  ]) {
    await app.req('config.update', { kind: 'recordingPreset', id, data: { encoderMode: 'own', container, video: { encoder, width: 640, height: 360, rateControl: 'cbr', settings: {} }, audio: { codec: audio } } });
    await sleep(1000);
    const before = new Set(readdirSync(`${data}/recordings`));
    await app.req('recording.start');
    for (let i = 0; i < 40 && (await recording()).state !== 'Streaming'; i++) await sleep(250);
    await sleep(3000);
    await app.req('recording.stop');
    for (let i = 0; i < 80 && (await recording()).state !== 'Idle'; i++) await sleep(250);
    await sleep(500);
    const file = readdirSync(`${data}/recordings`).find((f) => !before.has(f));
    const got = file ? codecs(`${data}/recordings/${file}`) : '';
    check(`records ${encoder} + ${audio} in ${container}`, got === expected, `${file} ${got}`);
  }
  const bad = await app.raw('config.update', { kind: 'recordingPreset', id, data: { container: 'mp4', audio: { codec: 'pcm' } } });
  check('PCM in MP4 is refused', !bad.ok && /format_codec/.test(bad.error.message), JSON.stringify(bad.error));
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  if (!fail) rmSync(`${data}/recordings`, { recursive: true, force: true }); // test video this run made
  console.log(`RECORDCODECS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
