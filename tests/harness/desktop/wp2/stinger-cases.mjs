// Stinger transition, the other cases: switch point, studio mode, the streamed picture, right after a
// restart, missing and broken files, preload, a scene removed during the switch. Frames are checked.
// Local MediaMTX only, fake keys. Usage: node stinger-cases.mjs <new workdir>
// Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { launch, startServer, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2];
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const FFMPEG = `${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`;
const ffmpeg = (...args) => {
  const p = spawnSync(FFMPEG, ['-v', 'error', '-y', ...args], { maxBuffer: 256 << 20 });
  if (p.status !== 0) throw new Error(`ffmpeg ${args.join(' ')}: ${p.stderr}`);
  return p.stdout;
};
/** [left, right] colour of every frame of the file, each 'r' 'g' 'b' or '?'. */
const colours = (file) => {
  const raw = ffmpeg('-i', file, '-vf', 'scale=8:8', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
  const at = (i, x) => {
    const [r, g, b] = [0, 1, 2].map((c) => raw[i + (4 * 8 + x) * 3 + c] > 140);
    return r && !g && !b ? 'r' : g && !r && !b ? 'g' : b && !r && !g ? 'b' : '?';
  };
  const out = ['', ''];
  for (let i = 0; i < raw.length; i += 8 * 8 * 3) {
    out[0] += at(i, 1);
    out[1] += at(i, 6);
  }
  return out;
};
const summary = (s) => (s.match(/(.)\1*/g) ?? []).map((x) => `${x[0]}${x.length}`).join(' ');
/** Old picture, then the video for at least `min` frames, then the new picture. */
const covered = (s, from, to, min = 30) => new RegExp(`^${from}+\\??g{${min},}\\??${to}+$`).test(s);

mkdirSync(`${work}/media`, { recursive: true });
const m = `${work}/media`.replaceAll('\\', '/');
ffmpeg('-f', 'lavfi', '-i', 'color=lime:s=1920x1080:r=30:d=1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', `${m}/full.mp4`);
// Left half opaque green, right half transparent: the right half shows when the scene changes underneath.
ffmpeg('-f', 'lavfi', '-i', 'color=black:s=1920x1080:r=30:d=1.5', '-vf', 'format=rgba,colorchannelmixer=aa=0,drawbox=x=0:y=0:w=960:h=1080:color=lime@1:t=fill:replace=1', '-c:v', 'qtrle', '-pix_fmt', 'argb', `${m}/half.mov`);
writeFileSync(`${m}/broken.mp4`, 'this is not a video');
for (const c of ['red', 'blue']) ffmpeg('-f', 'lavfi', '-i', `color=${c}:s=1920x1080`, '-frames:v', '1', `${m}/${c}.png`);

const server = startServer(0);
let app;
const data = `${work}/data`;
try {
  app = await launch(data);
  const state = async () => (await app.req('output.list')).recording.state;
  const record = async (during, ms = 2500) => {
    const { path } = await app.req('recording.start');
    for (let i = 0; i < 60 && (await state()) !== 'Streaming'; i++) await sleep(100);
    await sleep(400);
    await during();
    await sleep(ms);
    await app.req('recording.stop');
    for (let i = 0; i < 60 && (await state()) !== 'Idle'; i++) await sleep(100);
    await sleep(600);
    return colours(path);
  };
  const image = (await app.req('source.types')).types.find((t) => t.category === 'image').id;
  const scene = async (name, file) => {
    const id = (await app.req('scene.create', { name })).sceneId ?? (await app.req('scene.list')).scenes.find((s) => s.name === name).id;
    await app.req('source.create', { sceneId: id, type: image, name: `img-${name}`, settings: { file: `${m}/${file}.png` } });
    return id;
  };
  const red = await scene('red', 'red');
  const blue = await scene('blue', 'blue');
  const go = (sceneId) => app.req('scene.select', { sceneId });
  const set = (settings) => app.req('transition.setProperties', { settings });
  await go(red);
  await sleep(800);
  await app.req('transition.set', { type: 'obs_stinger_transition', durationMs: 600 });

  // 1. switch point: the right half changes about 750 ms after the video appeared on the left
  await set({ path: `${m}/half.mov`, transition_point: 750 });
  let [l, r] = await record(() => go(blue));
  const start = l.indexOf('g');
  const change = r.indexOf('b');
  check('alpha video shows over both pictures', start > 0 && /g{30,}/.test(l), summary(l));
  check('the scene changes at the switch point (750 ms = 45 frames)', change - start >= 40 && change - start <= 52, `video from frame ${start}, change at ${change} (${change - start})`);
  check('the new picture stays', l.at(-1) === 'b' && r.at(-1) === 'b', `${l.at(-1)}${r.at(-1)}`);

  // 2. studio mode: the transition button
  await set({ path: `${m}/full.mp4` });
  await app.req('studio.set', { enabled: true });
  await app.req('studio.setPreview', { sceneId: red });
  [l] = await record(() => app.req('studio.transition'));
  check('studio mode: the video covers the switch', covered(l, 'b', 'r', 80), summary(l));
  await app.req('studio.transition');
  await sleep(2200);
  await app.req('studio.set', { enabled: false });
  await go(red);
  await sleep(2200);

  // 3. the streamed picture, taken from the local server
  const a = (await app.req('output.list')).outputs.find((o) => o.name.startsWith('Local A'));
  await app.req('output.start', { id: a.id });
  let path = null;
  for (let i = 0; i < 80 && !path; i++) {
    await sleep(250);
    path = (await (await fetch('http://127.0.0.1:9997/v3/paths/list')).json()).items.find((p) => p.ready)?.name ?? null;
  }
  const out = `${work}/stream.flv`;
  const pull = spawn(FFMPEG, ['-v', 'error', '-y', '-i', `rtmp://127.0.0.1:1935/${path}`, '-t', '8', '-c', 'copy', out]);
  const pulled = new Promise((res) => pull.on('exit', res));
  await sleep(3500);
  await go(blue);
  await Promise.race([pulled, sleep(30000)]);
  if (pull.exitCode === null) pull.kill();
  await app.req('output.stop', { id: a.id });
  [l] = colours(out);
  check('streamed picture: the video covers the switch', covered(l, 'r', 'b', 80), summary(l));

  // 4. right after a restart: the saved stinger must work for the very first switch
  await sleep(1500);
  await go(red);
  await sleep(2200);
  await app.quit();
  app = await launch(data);
  [l] = await record(() => go(blue));
  check('first switch after a restart', covered(l, 'r', 'b', 80), summary(l));

  // 5. missing and broken files: the switch still happens, and a good file works again afterwards
  for (const bad of ['nothing.mp4', 'broken.mp4']) {
    await set({ path: `${m}/${bad}` });
    await go(red);
    await sleep(1500);
    await go(blue);
    await sleep(1500);
    [l] = await record(() => go(red));
    check(`${bad}: scenes still change`, /^b+\??r+$/.test(l), summary(l));
    await set({ path: `${m}/full.mp4` });
    [l] = await record(() => go(blue));
    check(`after ${bad}: the video is back`, covered(l, 'r', 'b', 80), summary(l));
  }

  // 6. preload to memory
  await set({ path: `${m}/full.mp4`, preload: true });
  [l] = await record(() => go(red));
  check('preload: the video covers the switch', covered(l, 'b', 'r'), summary(l));
  await set({ preload: false });

  // 7. a scene removed while the switch runs
  const extra = await scene('extra', 'red');
  await go(blue);
  await sleep(2200);
  await go(extra);
  await sleep(300);
  await app.req('scene.remove', { sceneId: extra });
  await sleep(1000);
  await go(red);
  await sleep(2200);
  [l] = await record(() => go(blue));
  check('after removing a scene mid-switch', covered(l, 'r', 'b', 80), summary(l));
  [l] = await record(() => go(red));
  check('and the switch after that', covered(l, 'b', 'r', 80), summary(l));

  await app.quit();
  app = null;
} catch (e) {
  fail++;
  console.log(`FAIL exception — ${e.stack}`);
} finally {
  if (app && app.exit === null) app.proc.kill();
  server.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`STINGERCASES passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
