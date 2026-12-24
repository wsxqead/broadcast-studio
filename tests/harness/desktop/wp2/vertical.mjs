// Portrait output next to landscape: one channel sends the main canvas, another a 9:16 picture of the same
// Program, to local servers on this PC only. Frames are read back with ffmpeg; the load of both is measured.
// Usage: node vertical.mjs <new workdir>  Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { mkdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys, startServer } from '../wp1/app.mjs';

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
const url = (key) => `rtmp://127.0.0.1:1935/live/${key}`;
const probe = (key) => spawnSync(`${bin}/ffprobe.exe`, ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', url(key)], { encoding: 'utf8', timeout: 20000 }).stdout.trim();
// The average colour of the left and right third of one received frame, as words.
function colours(key) {
  const r = spawnSync(`${bin}/ffmpeg.exe`, ['-v', 'error', '-i', url(key), '-frames:v', '1', '-vf', 'scale=90:90', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { timeout: 20000, maxBuffer: 1 << 20 });
  const d = r.stdout;
  if (!d || d.length < 90 * 90 * 3) return 'no frame';
  const word = (x) => {
    const sum = [0, 0, 0];
    for (let y = 40; y < 50; y++) for (let c = 0; c < 3; c++) sum[c] += d[(y * 90 + x) * 3 + c];
    const [red, green, blue] = sum.map((v) => v / 10);
    return red > 150 && blue < 100 ? 'red' : blue > 150 && red < 100 ? 'blue' : green > 150 ? 'green' : red < 40 && green < 40 && blue < 40 ? 'black' : `${red | 0}/${green | 0}/${blue | 0}`;
  };
  return `${word(5)},${word(30)},${word(84)}`; // the middle of a landscape picture is the colour boundary
}

let app;
let server;
try {
  server = startServer(0);
  app = await launch(data);
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const colour = (await app.req('source.types')).types.find((t) => t.category === 'color').id;
  const scene = async (name) => {
    await app.req('scene.create', { name });
    return (await app.req('scene.list')).scenes.find((s) => s.name === name).id;
  };
  // "halves": red left half, blue right half of the landscape canvas. "green": all green.
  const halves = await scene('halves');
  const video = (await app.req('engine.getState')).video;
  const W = video.baseWidth, H = video.baseHeight;
  const solid = (sceneId, name, abgr, width) => app.req('source.create', { sceneId, type: colour, name, settings: { color: abgr, width, height: H } });
  await solid(halves, 'red', 0xff0000ff, W / 2);
  await solid(halves, 'blue', 0xffff0000, W / 2);
  const blue = (await app.req('source.list', { sceneId: halves })).items.find((i) => i.name === 'blue');
  await app.req('source.setTransform', { sceneId: halves, itemId: blue.itemId, x: W / 2, y: 0 });
  const green = await scene('green');
  await solid(green, 'green', 0xff00ff00, W);
  await app.req('scene.select', { sceneId: halves });

  const profileId = (await app.req('config.list')).activeProfileId;
  const make = async (name, key, more) => {
    const made = await app.req('config.create', { kind: 'streamPreset', addToProfileId: profileId, data: { name, service: { adapter: 'custom-rtmp', settings: { server: 'rtmp://127.0.0.1:1935/live' } }, video: more } });
    await app.req('secret.set', { presetId: made.id, value: key });
    return made.id;
  };
  const wide = await make('wide', 'wide', { width: 1280, height: 720, bitrateKbps: 3000 });
  const tall = await make('tall', 'tall', { canvas: 'vertical', width: 720, height: 1280, bitrateKbps: 3000, verticalPosition: 0 });
  const saved = (await app.req('config.list')).items.streamPreset.find((p) => p.id === tall);
  check('the vertical choice is kept; an old preset has none', saved.video.canvas === 'vertical' && saved.video.verticalPosition === 0 && (await app.req('config.list')).items.streamPreset.find((p) => p.id === wide).video.canvas === undefined);
  const bad = await app.raw('config.update', { kind: 'streamPreset', id: tall, data: { video: { canvas: 'sideways' } } });
  check('an unknown picture kind is refused', !bad.ok, JSON.stringify(bad.error));

  const state = async (id) => (await app.req('output.list')).outputs.find((o) => o.id === id);
  const start = async (id) => {
    await app.req('output.start', { id });
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      const s = (await state(id))?.state;
      if (s === 'Streaming' || s === 'Failed') return s;
    }
    return 'timeout';
  };
  const stop = async (id) => {
    await app.req('output.stop', { id });
    for (let i = 0; i < 40 && (await state(id)).state !== 'Idle'; i++) await sleep(500);
  };
  await app.evaluate(`window.chrome.webview.addEventListener('message', (e) => { if (e.data?.event === 'engine.stats') window.__stats = e.data; })`);
  const stats = async () => {
    const m = await app.evaluate('window.__stats');
    const d = m.data ?? m.params ?? m.payload ?? m;
    return { activeFps: d.activeFps, frameTimeMs: d.frameTimeMs, lagged: d.laggedFrames, total: d.totalFrames, skipped: d.skippedFrames };
  };

  check('the landscape channel streams', (await start(wide)) === 'Streaming');
  await sleep(15000);
  const alone = await stats();
  check('the portrait channel streams at the same time', (await start(tall)) === 'Streaming');
  await sleep(3000);
  check('the server receives 1280x720 and 720x1280', probe('wide') === '1280,720' && probe('tall') === '720,1280', `${probe('wide')} ${probe('tall')}`);
  check('landscape shows both halves', colours('wide') === 'red,red,blue', colours('wide'));
  check('portrait, position left: only the red part', colours('tall') === 'red,red,red', colours('tall'));
  await app.req('scene.select', { sceneId: green });
  await sleep(2500);
  check('portrait follows the Program scene', colours('tall') === 'green,green,green', colours('tall'));
  await app.req('scene.select', { sceneId: halves });
  await sleep(15000);
  const both = await stats();
  const out = [await state(wide), await state(tall)];
  console.log(`LOAD one output: ${JSON.stringify(alone)}\nLOAD two outputs: ${JSON.stringify(both)}`);
  console.log(`LOAD dropped ${out.map((o) => `${o.droppedFrames}/${o.frames}`).join(' ')}`);
  check('neither output drops frames', out.every((o) => o.frames > 500 && o.droppedFrames === 0));
  check('the second picture costs no lagged or skipped frames', both.activeFps > 59 && both.lagged === alone.lagged && both.skipped === alone.skipped);
  await stop(tall);
  await stop(wide);
  await sleep(2500);

  await app.req('config.update', { kind: 'streamPreset', id: tall, data: { video: { verticalPosition: 100 } } });
  check('position right: only the blue part', (await start(tall)) === 'Streaming' && (await sleep(3000), colours('tall')) === 'blue,blue,blue', colours('tall'));
  await stop(tall);
  await app.req('config.update', { kind: 'streamPreset', id: tall, data: { video: { verticalFit: 'fit' } } });
  await start(tall);
  await sleep(3000);
  const contained = colours('tall');
  check('fit: the whole picture with both halves', contained === 'red,red,blue', contained);
  await stop(tall);
  let again = 0;
  for (let i = 0; i < 4; i++) {
    if ((await start(tall)) === 'Streaming') again++;
    await stop(tall);
  }
  check('the portrait channel starts again and again', again === 4, `${again}/4`);
  await sleep(3000);
  await app.quit();
  const log = readFileSync(`${data}/logs/desktop.log`, 'utf8');
  check('the canvas is removed when no channel uses it', /vertical canvas 720x1280\|fill\|0 removed/.test(log));
  check('no libobs allocation is left', /late bnum_allocs=0/.test(log), (log.match(/bnum_allocs=\d+/g) ?? []).join(' '));
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  server?.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`VERTICAL passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
