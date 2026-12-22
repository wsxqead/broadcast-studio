// WP2: added filters, slideshow, media playback controls and transitions, checked on recorded frames
// and after a restart. No sound (generated media has no audio track), nothing leaves this PC.
// Usage: node sources.mjs <workdir>   Env: BS_PREVIEW, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2];
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const ffmpeg = (...args) => {
  const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', ...args], { maxBuffer: 64 << 20 });
  if (p.status !== 0) throw new Error(`ffmpeg ${args.join(' ')}: ${p.stderr}`);
  return p.stdout;
};
/** Every frame as [left, right] RGB averages (sampled at 64x36; extreme area scaling is not accurate). */
const frames = (file) => {
  const [w, h] = [64, 36];
  const raw = ffmpeg('-i', file, '-vf', `scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
  return Array.from({ length: raw.length / (w * h * 3) }, (_, i) => {
    const half = [[0, 0, 0], [0, 0, 0]];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) half[x < w / 2 ? 0 : 1][c] += raw[(i * w * h + y * w + x) * 3 + c];
    return half.map((px) => px.map((v) => Math.round(v / ((w / 2) * h))));
  });
};
const is = (px, name) => {
  const [r, g, b] = px.map((v) => v > 140);
  const low = px.map((v) => v < 110);
  return { red: r && low[1] && low[2], green: g && low[0] && low[2], blue: b && low[0] && low[1], cyan: low[0] && g && b }[name];
};

mkdirSync(`${work}/media`, { recursive: true });
const m = `${work}/media`.replaceAll('\\', '/');
ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=8', '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', `${m}/clip.mp4`);
// A cube LUT that inverts colours.
const cube = ['LUT_3D_SIZE 2'];
for (const b of [0, 1]) for (const g of [0, 1]) for (const r of [0, 1]) cube.push(`${1 - r} ${1 - g} ${1 - b}`);
writeFileSync(`${m}/invert.cube`, `${cube.join('\n')}\n`);

let app;
try {
  app = await launch(`${work}/data`);
  const { baseWidth: w, baseHeight: h } = (await app.req('engine.getState')).video;
  ffmpeg('-f', 'lavfi', '-i', `color=red:s=${w / 2}x${h}`, '-f', 'lavfi', '-i', `color=blue:s=${w / 2}x${h}`, '-filter_complex', 'hstack', '-frames:v', '1', `${m}/halves.png`);
  for (const c of ['red', 'lime']) ffmpeg('-f', 'lavfi', '-i', `color=${c}:s=${w}x${h}`, '-frames:v', '1', `${m}/${c}.png`);
  ffmpeg('-f', 'lavfi', '-i', `color=lime:s=${w}x${h}:r=30:d=1.5`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', `${m}/stinger.mp4`);
  const record = async (ms, during) => {
    const { path } = await app.req('recording.start');
    for (let i = 0; i < 40 && (await app.req('output.list')).recording.state !== 'Streaming'; i++) await sleep(250);
    if (during) await during();
    await sleep(ms);
    await app.req('recording.stop');
    for (let i = 0; i < 40 && !['Idle', 'Failed'].includes((await app.req('output.list')).recording.state); i++) await sleep(250);
    await sleep(500);
    return frames(path);
  };
  const profile = await app.req('config.list');
  const rp = profile.items.profile.find((p) => p.id === profile.activeProfileId).recordingPresetId;
  await app.req('config.update', { kind: 'recordingPreset', id: rp, data: { container: 'mkv', autoRemux: false, split: { enabled: false, minutes: 0, sizeMb: 0 } } });
  const scene = async (name) => {
    const r = await app.req('scene.create', { name });
    const id = r.sceneId ?? (await app.req('scene.list')).scenes.find((s) => s.name === name).id;
    await app.req('scene.select', { sceneId: id });
    return id;
  };
  const items = async (sceneId) => (await app.req('source.list', { sceneId })).items;
  const create = async (sceneId, type, name, settings) => {
    const r = await app.req('source.create', { sceneId, type, name, ...(settings ? { settings } : {}) });
    return r.sourceId ?? (await items(sceneId)).find((i) => i.itemId === r.itemId).sourceId;
  };
  const props = async (params) => (await app.req('source.getProperties', params)).properties;
  const flat = (list) => list.flatMap((p) => (p.type === 'group' ? [p, ...flat(p.children)] : [p]));
  const prop = async (params, name) => flat(await props(params)).find((p) => p.name === name);
  await app.req('transition.set', { type: 'cut_transition' });

  // 1. source types
  const types = (await app.req('source.types')).types;
  const typeId = (category) => types.find((t) => t.category === category)?.id;
  check('slideshow source is offered', !!typeId('slideshow'), typeId('slideshow'));
  const main = await scene('wp2');
  const media = await create(main, typeId('media'), 'clip', { local_file: `${m}/clip.mp4`, looping: true });
  const image = await create(main, typeId('image'), 'halves', { file: `${m}/halves.png` });
  // 2. filters: availability, settings, effect
  const offered = async (sourceId) => (await app.req('filter.list', { sourceId })).types.filter((t) => t.available).map((t) => t.id);
  const added = ['luma_key_filter_v2', 'clut_filter', 'scroll_filter', 'gpu_delay', 'hdr_tonemap_filter'];
  const imageTypes = await offered(image);
  const mediaTypes = await offered(media);
  check('added video filters are offered', added.every((t) => imageTypes.includes(t)), imageTypes.join(','));
  check('async delay only for async sources', mediaTypes.includes('async_delay_filter') && !imageTypes.includes('async_delay_filter'));
  const audio = ['basic_eq_filter', 'upward_compressor_filter', 'invert_polarity_filter'];
  check('added audio filters are offered for a media source', audio.every((t) => mediaTypes.includes(t)));
  for (const t of audio) await app.req('filter.add', { sourceId: media, type: t, name: t });
  await app.req('filter.add', { sourceId: media, type: 'async_delay_filter', name: 'delay' });
  await app.req('source.setProperties', { sourceId: media, filter: 'basic_eq_filter', settings: { low: -6, high: 4 } });
  await app.req('source.setProperties', { sourceId: media, filter: 'delay', settings: { delay_ms: 250 } });
  for (const t of added) await app.req('filter.add', { sourceId: image, type: t, name: t });
  for (const t of added) await app.req('filter.update', { sourceId: image, name: t, enabled: false });
  await app.req('source.setVisible', { sceneId: main, itemId: (await items(main)).find((i) => i.sourceId === media).itemId, visible: false });
  const plain = (await record(1500)).at(-1);
  check('image is recorded as drawn (red | blue)', is(plain[0], 'red') && is(plain[1], 'blue'), JSON.stringify(plain));
  await app.req('source.setProperties', { sourceId: image, filter: 'clut_filter', settings: { image_path: `${m}/invert.cube` } });
  await app.req('filter.update', { sourceId: image, name: 'clut_filter', enabled: true });
  const lut = (await record(1500)).at(-1);
  check('LUT filter changes the colours (inverted)', is(lut[0], 'cyan') && !is(lut[1], 'blue'), JSON.stringify(lut));
  await app.req('filter.update', { sourceId: image, name: 'clut_filter', enabled: false });
  await app.req('source.setProperties', { sourceId: image, filter: 'scroll_filter', settings: { speed_x: 500, loop: true } });
  await app.req('filter.update', { sourceId: image, name: 'scroll_filter', enabled: true });
  const scrolled = await record(4000);
  check('scroll filter moves the picture', scrolled.some((f) => is(f[0], 'blue')) && scrolled.some((f) => is(f[0], 'red')));
  await app.req('filter.update', { sourceId: image, name: 'scroll_filter', enabled: false });

  // 3. media playback controls
  await app.req('source.setVisible', { sceneId: main, itemId: (await items(main)).find((i) => i.sourceId === media).itemId, visible: true });
  const state = () => app.req('source.media', { sourceId: media });
  await sleep(1500);
  let s = await state();
  check('media state: playing with length', s.controllable && s.state === 'playing' && Math.abs(s.durationMs - 8000) < 300, JSON.stringify(s));
  await app.req('source.mediaControl', { sourceId: media, action: 'playPause' });
  await sleep(500);
  const held = await state();
  await sleep(1000);
  s = await state();
  check('pause holds the position', s.state === 'paused' && Math.abs(s.timeMs - held.timeMs) < 100, `${held.timeMs} → ${s.timeMs}`);
  await app.req('source.mediaControl', { sourceId: media, action: 'playPause' });
  await sleep(300);
  await app.req('source.mediaControl', { sourceId: media, action: 'seek', timeMs: 6000 });
  await sleep(700);
  s = await state();
  check('seek moves the position', s.timeMs > 6000 && s.timeMs < 7400, `${s.timeMs}`);
  await app.req('source.mediaControl', { sourceId: media, action: 'restart' });
  await sleep(700);
  s = await state();
  check('restart plays from the start', s.state === 'playing' && s.timeMs < 2000, `${s.timeMs}`);
  await app.req('source.mediaControl', { sourceId: media, action: 'stop' });
  await sleep(700);
  check('stop stops playback', ['stopped', 'ended', 'none'].includes((await state()).state), (await state()).state);
  check('a picture is not controllable', (await app.req('source.media', { sourceId: image })).controllable === false);

  // 4. slideshow with the file list
  const showScene = await scene('show');
  const show = await create(showScene, typeId('slideshow'), 'slides');
  const list = await prop({ sourceId: show }, 'files');
  check('slideshow file list is editable', list?.type === 'editableList' && list.listType !== 'strings', JSON.stringify(list)?.slice(0, 120));
  await app.req('source.setProperties', { sourceId: show, settings: { files: [{ value: `${m}/red.png` }, { value: `${m}/lime.png` }] } });
  const manual = await prop({ sourceId: show }, 'slide_mode');
  if (manual) await app.req('source.setProperties', { sourceId: show, settings: { slide_mode: manual.items.at(-1).value } });
  check('file list is read back', (await prop({ sourceId: show }, 'files')).value.length === 2);
  await sleep(1500);
  const one = (await record(1000)).at(-1);
  await app.req('source.mediaControl', { sourceId: show, action: 'next' });
  await sleep(2000);
  const two = (await record(1000)).at(-1);
  check('next shows the other slide', (is(one[0], 'red') && is(two[0], 'green')) || (is(one[0], 'green') && is(two[0], 'red')), JSON.stringify([one[0], two[0]]));

  // 5. transitions: settings, stinger, kept per type
  const tl = await app.req('transition.set', {});
  check('seven transition types are available', tl.types.filter((t) => t.available).length === 7, tl.types.map((t) => t.id).join(','));
  await app.req('transition.set', { type: 'fade_to_color_transition', durationMs: 600 });
  await app.req('transition.setProperties', { settings: { color: 0xff00ff00, switch_point: 40 } });
  await app.req('transition.set', { type: 'wipe_transition' });
  const wipe = await app.req('transition.getProperties');
  check('luma wipe lists its shapes', (flat(wipe.properties).find((p) => p.name === 'luma_image')?.items.length ?? 0) > 3);
  await app.req('transition.set', { type: 'swipe_transition' });
  check('swipe has a direction setting', !!flat((await app.req('transition.getProperties')).properties).find((p) => p.name === 'direction'));
  await app.req('transition.set', { type: 'obs_stinger_transition' });
  await app.req('transition.setProperties', { settings: { path: `${m}/stinger.mp4`, transition_point: 750 } });
  const redScene = await scene('red');
  await create(redScene, typeId('image'), 'r', { file: `${m}/red.png` });
  await sleep(2500);
  const sting = await record(3000, async () => {
    await sleep(500);
    await app.req('scene.select', { sceneId: main });
  });
  const firstGreen = sting.findIndex((f) => is(f[0], 'green') && is(f[1], 'green'));
  check('stinger video covers the switch', firstGreen > 0 && is(sting.at(-1)[0], 'red') && !is(sting.at(-1)[1], 'green'), `green from frame ${firstGreen} of ${sting.length}, end ${JSON.stringify(sting.at(-1))}`);
  if (!(firstGreen > 0)) {
    // frame runs of equal colour, to see what the switch looked like
    const runs = [];
    for (const f of sting) { const k = JSON.stringify(f.map((c) => c.map((v) => (v > 128 ? 1 : 0)).join(''))); if (runs.at(-1)?.k === k) runs.at(-1).n++; else runs.push({ k, n: 1 }); }
    console.log('  runs', runs.map((r) => `${r.k}x${r.n}`).join(' '));
    for (const [from, to] of [[main, redScene], [redScene, main], [main, redScene], [redScene, main]]) {
      await sleep(1500);
      const again = await record(2500, async () => { await sleep(500); await app.req('scene.select', { sceneId: to }); });
      console.log('  again', again.findIndex((f) => is(f[0], 'green') && is(f[1], 'green')), again.length);
    }
  }
  await app.req('transition.set', { type: 'fade_to_color_transition' });
  const color = flat((await app.req('transition.getProperties')).properties).find((p) => p.name === 'color');
  check('settings are kept per transition type', (color?.value >>> 0) === 0xff00ff00, String(color?.value));

  // 6. hotkeys for media
  const hk = await app.raw('hotkey.set', { bindings: [{ action: 'media.playPause', arg: media, code: 'F8', ctrl: true, alt: true, shift: false, global: false }] });
  check('media hotkey is accepted with its source', hk.ok, JSON.stringify(hk.error ?? ''));

  // 7. saved and restored
  check('app quits', (await app.quit()) === 0);
  app = await launch(`${work}/data`, { args: [] });
  const names = async (sourceId) => (await app.req('filter.list', { sourceId })).filters.map((f) => f.type);
  check('filters are restored', (await names(image)).join() === added.join() && (await names(media)).join() === [...audio, 'async_delay_filter'].join(), (await names(image)).join());
  check('filter settings are restored', (await prop({ sourceId: media, filter: 'basic_eq_filter' }, 'low'))?.value === -6 && (await prop({ sourceId: media, filter: 'delay' }, 'delay_ms'))?.value === 250);
  check('slideshow files are restored', (await prop({ sourceId: show }, 'files'))?.value.length === 2);
  check('transition type and settings are restored', (await app.req('transition.set', {})).type === 'fade_to_color_transition' && (flat((await app.req('transition.getProperties')).properties).find((p) => p.name === 'color')?.value >>> 0) === 0xff00ff00);
  await app.req('transition.set', { type: 'obs_stinger_transition' });
  check('stinger file is restored after switching', flat((await app.req('transition.getProperties')).properties).find((p) => p.name === 'path')?.value.endsWith('stinger.mp4'));
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app) await app.quit();
  purgeKeys(`${work}/data`);
}
console.log(`SOURCES passed=${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
