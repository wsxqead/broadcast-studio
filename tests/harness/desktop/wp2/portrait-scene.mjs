// Portrait scenes: made from a scene and paired with it, edited without touching Program, sent by the
// vertical picture, kept across a restart.
// Usage: node portrait-scene.mjs <new workdir>  Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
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

  const made = await app.req('scene.createPortrait', { sceneId: halves, name: 'halves portrait' });
  const portrait = made.sceneId;
  const list = async () => await app.req('scene.list');
  const entry = async (id) => (await list()).scenes.find((s) => s.id === id);
  check('a portrait scene is made and paired', (await entry(portrait)).portrait === true && (await entry(halves)).portraitSceneId === portrait);
  check('it cannot go on Program', !(await app.raw('studio.setPreview', { sceneId: portrait })).ok && (await app.raw('scene.select', { sceneId: portrait })).ok === false && (await list()).currentSceneId === halves);
  await app.req('scene.editPortrait', { sceneId: portrait });
  const items = (await app.req('source.list', { sceneId: portrait })).items;
  check('editing it leaves Program alone and shows its sources', (await list()).editPortraitSceneId === portrait && (await list()).currentSceneId === halves && items.length === 2, items.map((i) => i.name).join());
  const original = (await app.req('source.list', { sceneId: halves })).items.map((i) => i.name).join();
  check('the copies keep the stacking order', items.map((i) => i.name).join() === original, `${original} / ${items.map((i) => i.name).join()}`);
  // green block over the whole 9:16 picture, above the fitted copies
  await solid(portrait, 'tall green', 0xff00ff00, 1080);
  await sleep(500); // a source's new size arrives with the next video frame
  const tg = (await app.req('source.list', { sceneId: portrait })).items.find((i) => i.name === 'tall green');
  await app.req('source.setTransform', { sceneId: portrait, itemId: tg.itemId, x: 0, y: 0, scaleX: 1, scaleY: 1920 / H });
  const tr = await app.req('source.getTransform', { sceneId: portrait, itemId: tg.itemId });
  await app.req('source.transformAction', { sceneId: portrait, itemId: tg.itemId, action: 'center' });
  const centred = await app.req('source.getTransform', { sceneId: portrait, itemId: tg.itemId });
  check('transform actions use the portrait size', Math.abs(centred.x) < 2 && Math.abs(centred.y) < 2, `${JSON.stringify(tr)} -> ${centred.x},${centred.y}`);
  check('the scene list marks it', await app.evaluate(`!!document.querySelector('[data-testid=portrait-editing]')`));

  const profileId = (await app.req('config.list')).activeProfileId;
  const tall = (await app.req('config.create', { kind: 'streamPreset', addToProfileId: profileId, data: { name: 'tall', service: { adapter: 'custom-rtmp', settings: { server: 'rtmp://127.0.0.1:1935/live' } }, video: { canvas: 'vertical', width: 720, height: 1280, bitrateKbps: 3000 } } })).id;
  await app.req('secret.set', { presetId: tall, value: 'tall' });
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
  check('the portrait channel streams', (await start(tall)) === 'Streaming');
  await sleep(3000);
  check('it shows the portrait scene, not Program', colours('tall') === 'green,green,green', colours('tall'));
  await app.req('scene.select', { sceneId: green });
  check('choosing a landscape scene leaves the portrait editor', (await list()).editPortraitSceneId === '');
  await sleep(2500);
  check('a scene without a pair is filled from Program', colours('tall') === 'green,green,green', colours('tall'));
  await app.req('source.setVisible', { sceneId: portrait, itemId: tg.itemId, visible: false });
  await app.req('scene.select', { sceneId: halves });
  await sleep(2500);
  const fitted = colours('tall');
  check('back on the paired scene the portrait composition returns', fitted !== 'green,green,green', fitted);
  await stop(tall);
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
  check('no libobs allocation is left', /late bnum_allocs=0/.test(readFileSync(`${data}/logs/desktop.log`, 'utf8')));

  app = await launch(data, { args: ['--dev-template'] });
  const kept = await entry(portrait);
  const again = (await app.req('source.list', { sceneId: portrait })).items;
  check('the portrait scene and the pair are kept', kept?.portrait === true && (await entry(halves)).portraitSceneId === portrait && again.length === 3, `${again.length}`);
  await app.req('scene.editPortrait', { sceneId: portrait });
  await app.req('source.transformAction', { sceneId: portrait, itemId: tg.itemId, action: 'center' });
  const reloaded = await app.req('source.getTransform', { sceneId: portrait, itemId: tg.itemId });
  check('and it is still 9:16', Math.abs(reloaded.x) < 2 && Math.abs(reloaded.y) < 2, `${reloaded.x},${reloaded.y}`);
  await app.req('scene.remove', { sceneId: portrait });
  check('removing it unpairs and ends the editor', (await entry(halves)).portraitSceneId === undefined && (await list()).editPortraitSceneId === '');
  await app.quit();
  check('closes normally again', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  server?.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`PORTRAITSCENE passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
