// WP2 video settings (ADV-01·02·03): 8K canvas, fractional and high frame rates, color formats and HDR.
// Judged from the recorded files with ffprobe. HDR *display* is not checked (no HDR screen).
// Usage: node video-settings.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(`${data}/recordings`, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const probe = (file) =>
  JSON.parse(spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-select_streams', 'v:0', '-show_streams', '-of', 'json', file], { encoding: 'utf8' }).stdout || '{}').streams?.[0] ?? {};

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const cfg = await app.req('config.list');
  const profile = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
  const rec = profile.recordingPresetId;
  const recording = async () => (await app.req('output.list')).recording;
  const setVideo = async (video) => {
    await app.req('config.update', { kind: 'profile', id: profile.id, data: { video } });
    await sleep(2500); // the canvas is rebuilt
  };
  const setEncoder = (encoder, width = 1280, height = 720) =>
    app.req('config.update', { kind: 'recordingPreset', id: rec, data: { container: 'mp4', encoderMode: 'own', video: { encoder, width, height, fpsDivisor: 1, bitrateKbps: 6000 } } });
  const record = async () => {
    const before = new Set(readdirSync(`${data}/recordings`));
    const started = await app.raw('recording.start');
    if (!started.ok) return { error: started.error.message };
    for (let i = 0; i < 40 && (await recording()).state !== 'Streaming'; i++) await sleep(250);
    await sleep(3000);
    await app.raw('recording.stop');
    for (let i = 0; i < 60 && (await recording()).state !== 'Idle'; i++) await sleep(250);
    await sleep(500);
    const file = readdirSync(`${data}/recordings`).find((f) => !before.has(f));
    return file ? probe(`${data}/recordings/${file}`) : { error: 'no file' };
  };
  const show = (s) => s.error ?? `${s.codec_name} ${s.width}x${s.height} ${s.r_frame_rate} ${s.pix_fmt} ${s.color_range}/${s.color_space}/${s.color_transfer}/${s.color_primaries}`;
  const canvas = { baseWidth: 1920, baseHeight: 1080, outputWidth: 0, outputHeight: 0, fps: 60, colorFormat: 'NV12', colorSpace: '709', colorRange: 'partial' };

  await setEncoder('nvenc');
  for (const [name, fps, fpsDen, rate] of [['29.97', 30000, 1001, '30000/1001'], ['59.94', 60000, 1001, '60000/1001'], ['144', 144, 1, '144/1']]) {
    await setVideo({ ...canvas, fps, fpsDen });
    const s = await record();
    check(`${name} fps is recorded exactly`, s.r_frame_rate === rate, show(s));
  }
  await setVideo(canvas); // fps without fpsDen: a whole number again
  const s60 = await record();
  check('a new whole rate drops the old denominator', s60.r_frame_rate === '60/1', show(s60));

  await setVideo({ ...canvas, baseWidth: 7680, baseHeight: 4320, fps: 30, scaleFilter: 'lanczos' });
  const k8 = await record();
  check('an 8K canvas composes and records at the channel size', k8.width === 1280 && k8.height === 720, show(k8));
  await setVideo({ ...canvas, outputWidth: 1280, outputHeight: 720, scaleFilter: 'area' });
  const scaled = await record();
  check('a scaled profile output with the area filter records', scaled.width === 1280, show(scaled));

  await setVideo({ ...canvas, colorSpace: '601', colorRange: 'full' });
  const sd = await record();
  check('601 full range is tagged', sd.color_space === 'smpte170m' && sd.color_range === 'pc', show(sd));
  await setVideo({ ...canvas, colorSpace: 'sRGB' });
  const srgb = await record();
  check('sRGB transfer is tagged', srgb.color_transfer === 'iec61966-2-1', show(srgb));
  await setEncoder('x264');
  await setVideo({ ...canvas, colorFormat: 'I444' });
  const i444 = await record();
  check('I444 with x264 records 4:4:4', i444.pix_fmt === 'yuv444p', show(i444));
  await setVideo({ ...canvas, colorFormat: 'BGRA' });
  const rgb = await record();
  check('the RGB canvas still records (converted for the encoder)', !rgb.error && rgb.width === 1280, show(rgb));

  for (const [space, transfer] of [['2100PQ', 'smpte2084'], ['2100HLG', 'arib-std-b67']]) {
    await setEncoder('hevc');
    await setVideo({ ...canvas, colorFormat: 'P010', colorSpace: space, sdrWhite: 250, hdrPeak: 1000 });
    const s = await record();
    check(`${space} records 10-bit HEVC with HDR tags`, s.codec_name === 'hevc' && s.pix_fmt === 'yuv420p10le' && s.color_transfer === transfer && s.color_primaries === 'bt2020', show(s));
    const av1 = await app.raw('config.update', { kind: 'recordingPreset', id: rec, data: { video: { encoder: 'av1' } } });
    const a = av1.ok ? await record() : { error: av1.error.message };
    if (a.error) console.log(`INFO AV1 NVENC not on this GPU: ${a.error}`);
    else check(`${space} records 10-bit AV1`, a.pix_fmt === 'yuv420p10le', show(a));
  }
  // the 16-bit 4:2:2 and 4:4:4 and the 10-bit 4:2:0 planar canvases
  for (const [format, colorSpace, encoder] of [['I010', '709', 'hevc'], ['P216', '2100PQ', 'hevc'], ['P416', '2100PQ', 'hevc']]) {
    await setEncoder(encoder);
    const set = await app.raw('config.update', { kind: 'profile', id: profile.id, data: { video: { ...canvas, colorFormat: format, colorSpace } } });
    await sleep(2500);
    const s = set.ok ? await record() : { error: set.error.message };
    const state = await recording();
    console.log(`INFO ${format}: ${show(s)} ${JSON.stringify(state)}`);
    // the encoder may refuse (16-bit HDR on this GPU): the recording must then say why, not end silently
    if (format === 'I010') check('I010 records 10-bit', s.codec_name === 'hevc' && s.pix_fmt === 'yuv420p10le', show(s));
    else check(`${format} with HDR: a file, or a failure that carries the encoder's reason`, !s.error || (state.state === 'Failed' && /2100/.test(JSON.stringify(state))), JSON.stringify(state));
  }
  await setVideo({ ...canvas, colorFormat: 'P010', colorSpace: '2100HLG', sdrWhite: 250, hdrPeak: 1000 });
  await setEncoder('svt_av1', 640, 360);
  const svt = await record();
  check('HDR with the software AV1 encoder records 10-bit', svt.pix_fmt === 'yuv420p10le', show(svt));

  // H.264 cannot take the HDR picture: refused with a reason, before anything starts.
  await setEncoder('nvenc');
  const refused = await record();
  check('H.264 recording is refused while HDR is on', /^hdr_codec\|/.test(refused.error ?? ''), refused.error);
  const replay = await app.raw('replay.start');
  check('H.264 replay buffer is refused while HDR is on', !replay.ok && /^hdr_codec\|/.test(replay.error.message), replay.error?.message);
  const outputs = (await app.req('output.list')).outputs;
  const out = await app.raw('output.start', { id: outputs[0].id });
  check('an H.264 channel is refused while HDR is on', !out.ok && /^(hdr_codec|no_key|no_server)\|/.test(out.error.message), out.error?.message);
  const pre = await app.req('preflight.run');
  check('the pre-broadcast check names the HDR conflict', JSON.stringify(pre).includes('hdr_codec'));
  const shot = await app.raw('screenshot.take');
  check('a screenshot of the HDR canvas does not fail', shot.ok, JSON.stringify(shot.error ?? shot.result));

  for (const [name, video] of [
    ['HDR on an 8-bit format', { colorFormat: 'NV12', colorSpace: '2100PQ' }],
    ['241 fps', { fps: 241 }],
    ['an unknown color format', { colorFormat: 'YUY2' }],
    ['a canvas beyond 8K', { baseWidth: 16384, baseHeight: 8640 }],
  ]) {
    const r = await app.raw('config.update', { kind: 'profile', id: profile.id, data: { video } });
    check(`${name} is refused`, !r.ok, r.error?.message);
  }
  await setVideo(canvas);
  const back = await record();
  check('back to SDR, H.264 records again', back.pix_fmt === 'yuv420p' && back.color_space === 'bt709', show(back));
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  if (!fail) rmSync(`${data}/recordings`, { recursive: true, force: true }); // test video this run made
  console.log(`VIDEOSETTINGS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
