// What is only seen in the picture: a filter on a whole scene (FLT-25), the per-item scale filter (EDT-10) and the
// HDR filters (FLT-19); also showing a recording in Explorer (REC-13) and names for assistive software (ENV-09).
// Test pictures made here; nothing is captured from this PC.
// Usage: node verify-render.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const m = `${work}/media`;
mkdirSync(m, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const ffmpeg = (...args) => {
  const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', ...args], { maxBuffer: 256 << 20 });
  if (p.status !== 0) throw new Error(`ffmpeg: ${p.stderr}`);
  return p.stdout;
};
ffmpeg('-f', 'lavfi', '-i', 'color=red:s=1920x1080', '-frames:v', '1', `${m}/red.png`);
ffmpeg('-f', 'lavfi', '-i', 'nullsrc=s=16x9,geq=lum=255*mod(X+Y\\,2):cb=128:cr=128', '-frames:v', '1', `${m}/checker.png`);
// A flat HDR10 picture (PQ, BT.2020): luma 600 of 1023 is a few hundred nits.
ffmpeg('-f', 'lavfi', '-i', 'color=black:s=1280x720:r=30', '-t', '20', '-vf', 'format=yuv420p10le,geq=lum=600:cb=512:cr=512', '-c:v', 'libx265', '-x265-params', 'log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc', '-color_primaries', 'bt2020', '-color_trc', 'smpte2084', '-colorspace', 'bt2020nc', `${m}/pq.mp4`);

/** The middle part of a picture file as RGB bytes (scaled with nearest, so no new shades appear). */
const pixels = (file, extra = []) => ffmpeg(...extra, '-i', file, '-frames:v', '1', '-vf', 'crop=iw/2:ih/2,scale=320:180:flags=neighbor', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
const mean = (raw, c) => raw.reduce((s, v, i) => s + (i % 3 === c ? v : 0), 0) / (raw.length / 3);
const between = (raw) => raw.reduce((n, v, i) => n + (i % 3 === 0 && v > 40 && v < 215 ? 1 : 0), 0) / (raw.length / 3);
const differ = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await app.req('transition.set', { type: 'cut_transition' });
  const types = (await app.req('source.types')).types;
  const of = (category) => types.find((t) => t.category === category).id;
  const scene = async (name) => {
    const { sceneId } = await app.req('scene.create', { name });
    await app.req('scene.select', { sceneId });
    return sceneId;
  };
  const shot = async () => {
    await sleep(900);
    return `${data}/recordings/${(await app.req('screenshot.take')).file}`;
  };

  // ---- FLT-25
  const whole = await scene('whole');
  await app.req('source.create', { sceneId: whole, type: of('image'), name: 'red', settings: { file: `${m}/red.png` } });
  const plain = pixels(await shot());
  check('a red picture fills the scene', mean(plain, 0) > 240 && mean(plain, 1) < 15, `${mean(plain, 0)} ${mean(plain, 1)}`);
  await app.req('filter.add', { sourceId: whole, type: 'color_filter_v2', name: 'hue' });
  await app.req('source.setProperties', { sourceId: whole, filter: 'hue', settings: { hue_shift: 120 } });
  const turned = pixels(await shot());
  check('a colour filter on the scene changes its picture', mean(turned, 0) < 100 && differ(turned, plain) > 80, `${[0, 1, 2].map((c) => mean(turned, c).toFixed(0))}`);
  await app.req('filter.update', { sourceId: whole, name: 'hue', enabled: false });
  check('and switching it off restores it', differ(pixels(await shot()), plain) < 2);

  // ---- EDT-10
  const scaled = await scene('scaled');
  const { itemId } = await app.req('source.create', { sceneId: scaled, type: of('image'), name: 'checker', settings: { file: `${m}/checker.png` } });
  const video = (await app.req('engine.getState')).video;
  await sleep(800);
  await app.req('source.setTransform', { sceneId: scaled, itemId, x: 0, y: 0, width: video.baseWidth, height: video.baseHeight });
  const looks = {};
  for (const scaleFilter of ['point', 'bilinear', 'bicubic', 'lanczos', 'area']) {
    await app.req('source.setBlend', { sceneId: scaled, itemId, scaleFilter });
    looks[scaleFilter] = pixels(await shot());
  }
  check('point scaling keeps the squares hard', between(looks.point) < 0.01, `${between(looks.point)}`);
  check('bilinear blurs them', between(looks.bilinear) > 0.2, `${between(looks.bilinear)}`);
  check('bicubic, lanczos and area each draw differently', differ(looks.bicubic, looks.bilinear) > 1 && differ(looks.lanczos, looks.bicubic) > 1 && differ(looks.area, looks.bilinear) > 1,
    `bicubic ${differ(looks.bicubic, looks.bilinear).toFixed(1)} lanczos ${differ(looks.lanczos, looks.bicubic).toFixed(1)} area ${differ(looks.area, looks.bilinear).toFixed(1)}`);

  // ---- FLT-19: tone mapping of an HDR source on the SDR canvas
  const hdr = await scene('hdr');
  const media = await app.req('source.create', { sceneId: hdr, type: of('media'), name: 'pq', settings: { local_file: `${m}/pq.mp4`, is_local_file: true, looping: true, hw_decode: false } });
  await sleep(3000);
  const untouched = mean(pixels(await shot()), 0);
  await app.req('filter.add', { sourceId: media.sourceId, type: 'hdr_tonemap_filter', name: 'tone' });
  await app.req('source.setProperties', { sourceId: media.sourceId, filter: 'tone', settings: { sdr_white_level_nits: 80 } });
  const low = mean(pixels(await shot()), 0);
  await app.req('source.setProperties', { sourceId: media.sourceId, filter: 'tone', settings: { sdr_white_level_nits: 480 } });
  const high = mean(pixels(await shot()), 0);
  check('the HDR picture arrives as a grey', untouched > 30 && untouched <= 255, `${untouched}`);
  check('the tone mapping filter changes how bright it comes out, by its setting', Math.abs(low - high) > 8, `none ${untouched.toFixed(0)}, white 80 nits ${low.toFixed(0)}, white 480 nits ${high.toFixed(0)}`);
  await app.req('filter.update', { sourceId: media.sourceId, name: 'tone', enabled: false });

  // ---- FLT-19: SDR on an HDR canvas, read back from a 10-bit recording
  const cfg = await app.req('config.list');
  const profile = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
  await app.req('config.update', { kind: 'recordingPreset', id: profile.recordingPresetId, data: { container: 'mp4', encoderMode: 'own', video: { encoder: 'hevc', width: 1280, height: 720, fpsDivisor: 1, bitrateKbps: 8000 } } });
  await app.req('config.update', { kind: 'profile', id: profile.id, data: { video: { baseWidth: 1920, baseHeight: 1080, outputWidth: 0, outputHeight: 0, fps: 30, colorFormat: 'P010', colorSpace: '2100PQ', colorRange: 'partial', sdrWhite: 300, hdrPeak: 1000 } } });
  await sleep(3000);
  const red = await scene('sdr-on-hdr');
  const still = await app.req('source.create', { sceneId: red, type: of('image'), name: 'red2', settings: { file: `${m}/red.png` } });
  const state = async () => (await app.req('output.list')).recording.state;
  const luma = async () => {
    await sleep(800);
    const before = new Set(readdirSync(`${data}/recordings`));
    await app.req('recording.start');
    for (let i = 0; i < 40 && (await state()) !== 'Streaming'; i++) await sleep(250);
    await sleep(2000);
    await app.req('recording.stop');
    for (let i = 0; i < 60 && (await state()) !== 'Idle'; i++) await sleep(250);
    await sleep(800);
    const file = readdirSync(`${data}/recordings`).find((f) => !before.has(f) && f.endsWith('.mp4'));
    const y = ffmpeg('-sseof', '-0.5', '-i', `${data}/recordings/${file}`, '-frames:v', '1', '-vf', 'crop=64:64,extractplanes=y', '-f', 'rawvideo', '-pix_fmt', 'gray16le', '-');
    let sum = 0;
    for (let i = 0; i + 1 < y.length; i += 2) sum += y.readUInt16LE(i);
    return sum / (y.length / 2) / 64; // 10-bit code value
  };
  const base = await luma();
  await app.req('filter.add', { sourceId: still.sourceId, type: 'sdr_on_hdr_filter', name: 'lift' });
  await app.req('source.setProperties', { sourceId: still.sourceId, filter: 'lift', settings: { sdr_white_level_nits: 480 } });
  const lifted = await luma();
  check('the SDR on HDR filter raises the level in the recording', base > 64 && lifted > base + 25, `10-bit luma ${base.toFixed(0)} → ${lifted.toFixed(0)}`);

  // ---- REC-13: the recording is shown selected in Explorer (a window this test closes again)
  const list = (await app.req('recording.list')).items;
  const windows = (close) =>
    spawnSync('pwsh', ['-NoProfile', '-Command', `$w = (New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.LocationURL -like '*${work.split('/').at(-1)}*' }; $w | ForEach-Object { $s = @($_.Document.SelectedItems()) | ForEach-Object { $_.Name }; "$($_.LocationURL)|$s"; ${close ? '$_.Quit()' : ''} }`], { encoding: 'utf8' }).stdout.trim();
  await app.req('recording.reveal', { name: list[0].name });
  let open = '';
  for (let i = 0; i < 12 && !open.includes(list[0].name); i++) {
    await sleep(1000);
    open = windows(false);
  }
  windows(true);
  check('Explorer opens the recording folder (which file it marks is not readable from here)', open.includes('recordings'), open.replace(/.*test-media/, '…'));

  // ---- ENV-09: every control has a name a screen reader can say
  const nameless = async () => {
    const { result } = await app.cdp('Accessibility.getFullAXTree');
    return result.nodes.filter((n) => !n.ignored && ['button', 'combobox', 'textbox', 'slider', 'checkbox', 'spinbutton', 'menuitem', 'tab', 'switch'].includes(n.role?.value) && !String(n.name?.value ?? '').trim()).map((n) => n.role.value);
  };
  const main = await nameless();
  check('no unnamed control on the main screen', main.length === 0, main.join());
  await app.click('button', '도움말');
  await sleep(300);
  await app.click('[role=menuitem]', '방송 설정 마법사');
  await sleep(800);
  const dialog = await nameless();
  check('nor in the setup wizard', dialog.length === 0, dialog.join());

  check('closes normally', (await app.quit()) === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  if (app) purgeKeys(data);
  console.log(`CYCLE5_RENDER passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
