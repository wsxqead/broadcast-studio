// Choosing another transition type must not show in the output. The type is changed many times during one
// recording; every frame must still be the scene. Usage: node transition-swap.mjs <new workdir>
// Env: BS_PREVIEW, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const m = `${work}/media`;
const data = `${work}/data`;
mkdirSync(m, { recursive: true });
const ffmpeg = (...args) => {
  const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', ...args], { maxBuffer: 256 << 20 });
  if (p.status !== 0) throw new Error(`ffmpeg: ${p.stderr}`);
  return p.stdout;
};
ffmpeg('-f', 'lavfi', '-i', 'color=red:s=1920x1080', '-frames:v', '1', `${m}/red.png`);
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
let app;
try {
  app = await launch(data);
  await app.req('scene.create', { name: 'red' });
  const red = (await app.req('scene.list')).scenes.find((s) => s.name === 'red').id;
  const image = (await app.req('source.types')).types.find((t) => t.category === 'image').id;
  await app.req('source.create', { sceneId: red, type: image, name: 'img', settings: { file: `${m}/red.png` } });
  await app.req('transition.set', { type: 'cut_transition' });
  await app.req('scene.select', { sceneId: red });
  await sleep(800);
  const state = async () => (await app.req('output.list')).recording.state;
  const { path } = await app.req('recording.start');
  for (let i = 0; i < 60 && (await state()) !== 'Streaming'; i++) await sleep(100);
  await sleep(500);
  const types = ['fade_transition', 'slide_transition', 'swipe_transition', 'cut_transition'];
  let swaps = 0;
  const end = Date.now() + 25000;
  while (Date.now() < end) {
    await app.req('transition.set', { type: types[swaps++ % types.length] });
    await sleep(20 + (swaps % 7) * 3); // drifts against the 16.7 ms frame clock
  }
  await sleep(500);
  await app.req('recording.stop');
  for (let i = 0; i < 60 && (await state()) !== 'Idle'; i++) await sleep(100);
  await sleep(500);
  const raw = ffmpeg('-i', path, '-vf', 'scale=8:8', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
  let other = 0;
  for (let o = 0; o < raw.length; o += 192) if (!(raw[o + 108] > 140 && raw[o + 109] < 140 && raw[o + 110] < 140)) other++;
  check('no frame changes while the transition type is changed', swaps > 100 && other === 0, `${swaps} changes, ${raw.length / 192} frames, ${other} not the scene`);
  if (!other) rmSync(path, { force: true });
  await app.quit();
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`TRANSITIONSWAP passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
