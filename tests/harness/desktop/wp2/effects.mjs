// Filters, transitions, slideshow and media controls, measured on the recorded picture and sound (not on
// command results), then again after a restart. Own data folder, desktop sound muted, nothing leaves this PC.
// Usage: node effects.mjs <new workdir>   Env: BS_PREVIEW, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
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
  if (p.status !== 0) throw new Error(`ffmpeg ${args.join(' ')}: ${p.stderr}`);
  return p.stdout;
};
const W = 64;
const H = 36;
/** Frames as raw rgb at 64x36; px(frame, x, y) reads one pixel. */
const frames = (file) => {
  const raw = ffmpeg('-i', file, '-vf', `scale=${W}:${H}:flags=neighbor`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
  return Array.from({ length: raw.length / (W * H * 3) }, (_, i) => raw.subarray(i * W * H * 3, (i + 1) * W * H * 3));
};
const px = (f, x, y = H / 2) => {
  const [r, g, b] = [0, 1, 2].map((c) => f[(y * W + x) * 3 + c] > 140);
  return r && !g && !b ? 'r' : g && !r && !b ? 'g' : b && !r && !g ? 'b' : r && g && b ? 'w' : !r && !g && !b ? 'k' : '?';
};
const sides = (f) => px(f, 16) + px(f, 48);
const audio = (file) => {
  const raw = ffmpeg('-i', file, '-map', '0:a:0', '-ac', '1', '-f', 'f32le', '-');
  const s = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
  const cut = s.subarray(Math.floor(s.length * 0.3), Math.floor(s.length * 0.9)); // the settled middle
  let sum = 0;
  let max = 0;
  let min = 0;
  for (const v of cut) {
    sum += v * v;
    max = Math.max(max, v);
    min = Math.min(min, v);
  }
  return { db: 10 * Math.log10(sum / cut.length + 1e-12), max, min };
};

const still = (name, filter) => ffmpeg('-f', 'lavfi', '-i', filter, '-frames:v', '1', `${m}/${name}.png`);
still('blue', 'color=blue:s=1920x1080');
still('green-red', 'color=lime:s=960x1080,pad=1920:1080:0:0:red');
ffmpeg('-f', 'lavfi', '-i', 'color=lime:s=960x1080', '-f', 'lavfi', '-i', 'color=red:s=960x1080', '-filter_complex', 'hstack', '-frames:v', '1', `${m}/green-red.png`);
ffmpeg('-f', 'lavfi', '-i', 'color=white:s=960x1080', '-f', 'lavfi', '-i', 'color=black:s=960x1080', '-filter_complex', 'hstack', '-frames:v', '1', `${m}/white-black.png`);
ffmpeg('-f', 'lavfi', '-i', 'color=white:s=960x1080', '-f', 'lavfi', '-i', 'color=0x202020:s=960x1080', '-filter_complex', 'hstack', '-frames:v', '1', `${m}/white-dark.png`);
ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=1920x1080', '-frames:v', '1', '-vf', 'gblur=sigma=6', `${m}/soft.png`);
for (const [n, c] of [['red', 'red'], ['green', 'lime'], ['white', 'white']]) still(n, `color=${c}:s=1920x1080`);
// red 2 s, green 2 s, blue 4 s: what is on screen tells where playback is
ffmpeg('-f', 'lavfi', '-i', 'color=red:s=1920x1080:r=30:d=2', '-f', 'lavfi', '-i', 'color=lime:s=1920x1080:r=30:d=2', '-f', 'lavfi', '-i', 'color=blue:s=1920x1080:r=30:d=4', '-filter_complex', 'concat=n=3', '-c:v', 'libx264', '-g', '15', '-pix_fmt', 'yuv420p', `${m}/clock.mp4`);
const wav = (name, expr) => ffmpeg('-f', 'lavfi', '-i', expr, '-t', '30', '-ar', '48000', '-c:a', 'pcm_s16le', `${m}/${name}.wav`);
wav('tone', 'sine=frequency=1000:sample_rate=48000,volume=0.8');
wav('quiet', 'sine=frequency=1000:sample_rate=48000,volume=-12dB');
wav('pulse', "aevalsrc='if(lt(mod(t,0.01),0.001),0.6,-0.067)':s=48000");
wav('noise', 'anoisesrc=color=white:amplitude=0.05:sample_rate=48000');

const data = `${work}/data`;
let app;
try {
  app = await launch(data);
  const state = async () => (await app.req('output.list')).recording.state;
  const record = async (ms, during) => {
    const { path } = await app.req('recording.start');
    for (let i = 0; i < 60 && (await state()) !== 'Streaming'; i++) await sleep(100);
    if (during) await during();
    await sleep(ms);
    await app.req('recording.stop');
    for (let i = 0; i < 60 && (await state()) !== 'Idle'; i++) await sleep(100);
    await sleep(600);
    return path;
  };
  const last = async () => frames(await record(1200)).at(-1);
  for (const c of (await app.req('audio.list')).channels.filter((x) => x.id.startsWith('global:'))) await app.req('audio.setMuted', { id: c.id, muted: true });
  const types = (await app.req('source.types')).types;
  const typeId = (c) => types.find((t) => t.category === c).id;
  const scene = async (name) => {
    const id = (await app.req('scene.create', { name })).sceneId ?? (await app.req('scene.list')).scenes.find((s) => s.name === name).id;
    await app.req('scene.select', { sceneId: id });
    await sleep(500);
    return id;
  };
  const add = async (sceneId, category, name, settings) => {
    const r = await app.req('source.create', { sceneId, type: typeId(category), name, settings });
    return r.sourceId ?? (await app.req('source.list', { sceneId })).items.find((i) => i.itemId === r.itemId).sourceId;
  };
  await app.req('transition.set', { type: 'cut_transition' });

  // ---------------------------------------------------------------- video filters (blue behind)
  const video = await scene('video');
  await add(video, 'image', 'back', { file: `${m}/blue.png` });
  const pic = await add(video, 'image', 'front', { file: `${m}/green-red.png` });
  const filter = async (type, settings, source = pic) => {
    await app.req('filter.add', { sourceId: source, type, name: type });
    if (settings) await app.req('source.setProperties', { sourceId: source, filter: type, settings });
    await sleep(500);
  };
  const off = (type, source = pic) => app.req('filter.remove', { sourceId: source, name: type });
  const image = async (file) => app.req('source.setProperties', { sourceId: pic, settings: { file: `${m}/${file}.png` } });
  let s = sides(await last());
  check('baseline: the picture as drawn', s === 'gr', s);
  for (const type of ['chroma_key_filter_v2', 'color_key_filter_v2']) {
    await filter(type, { key_color_type: 'green' });
    s = sides(await last());
    check(`${type}: green becomes the picture behind`, s === 'br', s);
    await off(type);
  }
  await filter('mask_filter_v2', { type: 'mask_color_filter.effect', image_path: `${m}/white-black.png`, stretch: true });
  s = sides(await last());
  check('mask_filter_v2: the black half of the mask hides', s === 'gb', s);
  await off('mask_filter_v2');
  await filter('scale_filter', { resolution: '960x540' });
  let f = await last();
  check('scale_filter: the source gets the chosen size', px(f, 8, 8) === 'g' && px(f, 24, 8) === 'r' && px(f, 48, 8) === 'b' && px(f, 8, 27) === 'b', [px(f, 8, 8), px(f, 24, 8), px(f, 48, 8), px(f, 8, 27)].join(''));
  await off('scale_filter');
  await image('white-dark');
  await filter('luma_key_filter_v2', { luma_min: 0.5, luma_max: 1.0 });
  s = sides(await last());
  check('luma_key_filter: the dark half is keyed out', s === 'wb', s);
  await off('luma_key_filter_v2');
  await image('soft');
  const sharpnessOf = (file) => {
    const raw = ffmpeg('-sseof', '-0.3', '-i', file, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-');
    let sum = 0;
    for (let i = 1; i < raw.length; i++) sum += Math.abs(raw[i] - raw[i - 1]);
    return sum / raw.length;
  };
  const plain = sharpnessOf(await record(1500));
  await filter('sharpness_filter_v2', { sharpness: 1.0 });
  const sharp = sharpnessOf(await record(1500));
  check('sharpness_filter: neighbouring pixels differ more', sharp > plain * 1.15, `${plain.toFixed(3)} -> ${sharp.toFixed(3)}`);
  await off('sharpness_filter_v2');

  // delays: the clip is restarted during the recording; the colour changes arrive later
  const clockScene = await scene('clock');
  const clock = await add(clockScene, 'media', 'clock', { local_file: `${m}/clock.mp4`, looping: true });
  // the recording starts, the clip restarts 500 ms later: the frame where green first appears after red
  const greenAt = async () => {
    const out = frames(await record(3800, async () => {
      await sleep(500);
      await app.req('source.mediaControl', { sourceId: clock, action: 'restart' });
    }));
    const seq = out.map((x) => px(x, 32)).join('');
    const red = seq.indexOf('r', 25);
    return { at: seq.indexOf('g', red), seq: (seq.match(/(.)\1*/g) ?? []).map((x) => x[0] + x.length).join(' ') };
  };
  await sleep(500);
  const base = await greenAt();
  for (const type of ['gpu_delay', 'async_delay_filter']) {
    await filter(type, { delay_ms: 500 }, clock);
    const d = await greenAt();
    check(`${type}: the picture comes about 500 ms (30 frames) later`, d.at - base.at >= 22 && d.at - base.at <= 40, `green at ${base.at} -> ${d.at} (${base.seq} | ${d.seq})`);
    await off(type, clock);
    await sleep(500);
  }

  // ---------------------------------------------------------------- media playback, by the picture
  const colour = async () => px(frames(await record(400)).at(-1), 32);
  await app.req('source.mediaControl', { sourceId: clock, action: 'restart' });
  await sleep(600);
  await app.req('source.mediaControl', { sourceId: clock, action: 'playPause' });
  await sleep(2500);
  check('media pause: the first colour stays on screen', (await colour()) === 'r');
  await app.req('source.mediaControl', { sourceId: clock, action: 'seek', timeMs: 5000 });
  await sleep(800);
  check('media seek while paused shows the new position', (await colour()) === 'b');
  await app.req('source.mediaControl', { sourceId: clock, action: 'seek', timeMs: 2500 });
  await sleep(800);
  check('media seek back', (await colour()) === 'g');
  const restarted = frames(await record(1000, async () => app.req('source.mediaControl', { sourceId: clock, action: 'restart' })));
  check('media restart shows the start', restarted.some((x) => px(x, 32) === 'r'));
  await app.req('source.mediaControl', { sourceId: clock, action: 'stop' });
  await sleep(800);
  check('media stop clears the picture', (await colour()) === 'k');

  // ---------------------------------------------------------------- slideshow
  const showScene = await scene('slides');
  const show = await add(showScene, 'slideshow', 'slides', { files: [{ value: `${m}/red.png` }, { value: `${m}/green.png` }, { value: `${m}/blue.png` }], slide_time: 1500, transition: 'cut', transition_speed: 100 });
  const seen = (seq) => (seq.match(/(.)\1*/g) ?? []).filter((x) => x.length > 10).map((x) => x[0]).join('');
  const auto = seen(frames(await record(5500)).map((x) => px(x, 32)).join(''));
  check('slideshow advances on its own through the files', /rgb|gbr|brg/.test(auto), auto);
  await app.req('source.setProperties', { sourceId: show, settings: { slide_mode: 'mode_manual' } });
  await sleep(800);
  const one = await colour();
  await app.req('source.mediaControl', { sourceId: show, action: 'next' });
  await sleep(800);
  const two = await colour();
  await app.req('source.mediaControl', { sourceId: show, action: 'previous' });
  await sleep(800);
  const back = await colour();
  check('slideshow next and previous', one !== two && back === one, `${one} ${two} ${back}`);

  // ---------------------------------------------------------------- transitions (mid-switch picture)
  const redScene = await scene('t-red');
  await add(redScene, 'image', 't-red', { file: `${m}/red.png` });
  const blueScene = await scene('t-blue');
  await add(blueScene, 'image', 't-blue', { file: `${m}/blue.png` });
  await app.req('scene.select', { sceneId: redScene });
  await sleep(500);
  let at = redScene;
  const run = async (type, settings) => {
    await app.req('transition.set', { type, durationMs: 1000 });
    if (settings) await app.req('transition.setProperties', { settings });
    await sleep(300);
    const from = at;
    at = from === redScene ? blueScene : redScene;
    const out = frames(await record(2000, async () => {
      await sleep(400);
      await app.req('scene.select', { sceneId: at });
    }));
    const endColour = at === redScene ? 'r' : 'b';
    const startColour = endColour === 'r' ? 'b' : 'r';
    const mid = out.filter((x) => {
      const cells = [3, 18, 32].flatMap((row) => [4, 16, 32, 48, 60].map((col) => px(x, col, row)));
      return !cells.every((c) => c === startColour) && !cells.every((c) => c === endColour);
    });
    return { out, mid, startColour, endColour, done: sides(out.at(-1)) === endColour + endColour };
  };
  const split = (r) => r.mid.filter((x) => new Set([4, 16, 32, 48, 60].map((col) => px(x, col))).size > 1).length;
  const firstChanged = (r) => {
    const x = r.mid.find((fr) => px(fr, 4) !== px(fr, 60));
    return x ? (px(x, 4) === r.endColour ? 'left' : 'right') : 'none';
  };
  let t = await run('fade_to_color_transition', { color: 0xff00ff00, switch_point: 50 });
  check('fade to colour shows the chosen colour in the middle', t.done && t.mid.some((x) => sides(x) === 'gg'), `mid=${t.mid.length}`);
  const sideOf = {};
  for (const direction of ['left', 'right']) {
    t = await run('swipe_transition', { direction });
    sideOf[direction] = firstChanged(t);
    check(`swipe ${direction}: both pictures side by side during the switch`, t.done && split(t) > 20, `frames=${split(t)} first=${sideOf[direction]}`);
  }
  check('swipe direction changes the side the new picture comes from', sideOf.left !== sideOf.right, JSON.stringify(sideOf));
  t = await run('slide_transition', { direction: 'left' });
  check('slide: both pictures side by side during the switch', t.done && split(t) > 20, `frames=${split(t)}`);
  t = await run('wipe_transition', { luma_image: 'linear-h.png', luma_invert: false, luma_softness: 0.0 });
  const horizontal = split(t);
  check('luma wipe (linear-h): a boundary crosses the picture', t.done && horizontal > 20, `frames=${horizontal}`);
  t = await run('wipe_transition', { luma_image: 'linear-v.png' });
  const vertical = t.mid.filter((x) => px(x, 32, 3) !== px(x, 32, 32)).length;
  check('luma wipe (linear-v): the shape setting changes the direction', t.done && vertical > 20 && split(t) < horizontal / 2, `top/bottom=${vertical} left/right=${split(t)}`);
  await app.req('transition.set', { type: 'cut_transition' });

  // ---------------------------------------------------------------- audio filters (recorded sound)
  const sound = await scene('sound');
  const player = await add(sound, 'media', 'sound', { local_file: `${m}/tone.wav`, looping: true });
  const load = async (name) => {
    await app.req('source.setProperties', { sourceId: player, settings: { local_file: `${m}/${name}.wav` } });
    await sleep(1200);
  };
  const measure = async () => audio(await record(3000));
  const compare = async (file, type, settings) => {
    await load(file);
    const before = await measure();
    await filter(type, settings, player);
    await sleep(1200);
    const after = await measure();
    await off(type, player);
    return { before, after, change: after.db - before.db, text: `${before.db.toFixed(1)} -> ${after.db.toFixed(1)} dB` };
  };
  let r = await compare('tone', 'basic_eq_filter', { low: 0, mid: -20, high: 0 });
  check('3-band EQ: cutting the mid band lowers a 1 kHz tone', r.change < -10, r.text);
  r = await compare('tone', 'basic_eq_filter', { low: -20, mid: 0, high: 0 });
  check('3-band EQ: cutting the low band leaves a 1 kHz tone', Math.abs(r.change) < 3, r.text);
  r = await compare('quiet', 'upward_compressor_filter', { threshold: -10, ratio: 0.5, output_gain: 0 });
  check('upward compressor raises a quiet tone', r.change > 3, r.text);
  r = await compare('pulse', 'invert_polarity_filter');
  check('invert polarity flips the wave', r.before.max > -2 * r.before.min && -r.after.min > 2 * r.after.max, `max/min ${r.before.max.toFixed(2)}/${r.before.min.toFixed(2)} -> ${r.after.max.toFixed(2)}/${r.after.min.toFixed(2)}`);
  r = await compare('noise', 'noise_suppress_filter_v2', { method: 'speex', suppress_level: -30 });
  check('noise suppression (speex) lowers white noise', r.change < -6, r.text);
  // RNNoise is a neural model: on steady white noise its attenuation comes late and differs between
  // runs of the same file (measured 0 to -60 dB after 6 s). Ask that it engages, not how fast.
  const tries = [];
  for (let i = 0; i < 3 && !tries.some((x) => x.change < -6); i++) tries.push(await compare('noise', 'noise_suppress_filter_v2', { method: 'rnnoise' }));
  check('noise suppression (rnnoise) engages on white noise within 3 tries', tries.some((x) => x.change < -6), tries.map((x) => x.text).join(' | '));
  r = await compare('quiet', 'expander_filter', { threshold: -10, ratio: 6, output_gain: 0 });
  check('expander lowers a signal under its threshold', r.change < -8, r.text);

  // ---------------------------------------------------------------- restart: filters and settings come back and work
  await app.req('scene.select', { sceneId: video });
  await image('green-red');
  await filter('chroma_key_filter_v2', { key_color_type: 'green' });
  await filter('basic_eq_filter', { mid: -20 }, player);
  await load('tone');
  await app.req('transition.set', { type: 'wipe_transition', durationMs: 1000 });
  await app.req('transition.setProperties', { settings: { luma_image: 'linear-v.png' } });
  await sleep(2000);
  await app.quit();
  app = await launch(data);
  s = sides(await last());
  check('after restart: the chroma key still works', s === 'br', s);
  const list = (await app.req('filter.list', { sourceId: player })).filters;
  await app.req('scene.select', { sceneId: sound });
  await sleep(1500);
  const eq = await measure();
  check('after restart: the EQ still works', list.length === 1 && eq.db < -18, `${eq.db.toFixed(1)} dB, filters=${list.map((x) => x.type)}`);
  const tr = await app.req('transition.set', {});
  const shape = (await app.req('transition.getProperties')).properties.find((p) => p.name === 'luma_image')?.value;
  check('after restart: the transition and its shape', tr.type === 'wipe_transition' && shape === 'linear-v.png', `${tr.type} ${shape}`);
  await app.quit();
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`EFFECTS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
