// Cycle 5 (VCR-01/02): with the camera filter registered, another program (FFmpeg's DirectShow input) sees
// Onframe's picture. Needs "Onframe Virtual Camera" registered by the user; nothing is registered here.
// Usage: node vcam-registered.mjs <new workdir>   Env: BS_PREVIEW, BS_FFMPEG_BIN
import { mkdirSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
mkdirSync(work, { recursive: true });
const ffmpeg = `${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`;
const CAMERA = 'video=Onframe Virtual Camera';
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
// The mean colour of the last of a few frames the camera hands out, and the size it offers.
const look = () => {
  const r = spawnSync(ffmpeg, ['-hide_banner', '-f', 'dshow', '-i', CAMERA, '-frames:v', '10', '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { timeout: 20000 });
  const out = r.stdout ?? Buffer.alloc(0);
  return { rgb: out.length >= 3 ? [...out.subarray(out.length - 3)] : null, size: /Video: .*?(\d{3,5}x\d{3,5})/.exec(String(r.stderr))?.[1] };
};
const near = (rgb, want) => !!rgb && rgb.every((v, i) => Math.abs(v - want[i]) < 40);

let app;
try {
  const list = spawnSync(ffmpeg, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { encoding: 'utf8' }).stderr;
  check('Windows lists the camera', list.includes('"Onframe Virtual Camera"'));
  app = await launch(`${work}/data`);
  const scene = 'vcam-scene';
  await app.req('scene.create', { name: scene });
  const sceneId = (await app.req('scene.list')).scenes.find((s) => s.name === scene).id;
  await app.req('scene.select', { sceneId });
  const type = (await app.req('source.types')).types.find((t) => t.category === 'color').id;
  await app.req('source.create', { sceneId, type, name: 'vcam-color', settings: { color: 0xff0000ff, width: 1920, height: 1080 } });
  const started = await app.req('virtualcam.start');
  check('starts and knows it is registered', started.active === true && started.registered === true, JSON.stringify(started));
  await sleep(1500);
  const red = look();
  check('another program receives the Program picture', near(red.rgb, [255, 0, 0]), JSON.stringify(red));
  await app.req('source.create', { sceneId, type, name: 'vcam-green', settings: { color: 0xff00ff00, width: 1920, height: 1080 } });
  await sleep(1500);
  const green = look();
  check('and follows a change', near(green.rgb, [0, 255, 0]), JSON.stringify(green));
  // VCR-02: one source instead of Program (the red one, which the green one covers in Program).
  await app.req('virtualcam.set', { type: 'source', name: 'vcam-color' });
  await sleep(1500);
  const one = look();
  check('the camera can show one source instead of Program', near(one.rgb, [255, 0, 0]), JSON.stringify(one));
  await app.req('virtualcam.set', { type: 'program', name: '' });
  await sleep(1500);
  check('and Program again', near(look().rgb, [0, 255, 0]));
  // Stop while a reader holds the camera open, then start again.
  const reader = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'dshow', '-i', CAMERA, '-t', '8', '-f', 'null', '-']);
  const ended = new Promise((r) => reader.once('exit', r));
  await sleep(2000);
  const stopped = await app.req('virtualcam.stop');
  check('stops while another program reads it', stopped.active === false);
  await sleep(1000);
  const again = await app.req('virtualcam.start');
  check('starts again with the reader still there or gone', again.active === true, JSON.stringify(again));
  await ended;
  await sleep(1000);
  const after = look();
  check('a new reader gets the picture again', near(after.rgb, [0, 255, 0]), JSON.stringify(after));
  await app.req('virtualcam.stop');
  await sleep(1000);
  const off = look();
  check('nothing of Program is left after stopping', !near(off.rgb, [0, 255, 0]), JSON.stringify(off));
  check('closes normally', (await app.quit()) === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  purgeKeys(`${work}/data`);
  console.log(`CYCLE5_VCAM passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
