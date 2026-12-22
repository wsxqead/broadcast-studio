// WP2: the new controls in the real window - media controls, file list editor, transition settings,
// recording buttons. Clicks the DOM of our own app. Usage: node ui.mjs <workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN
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
mkdirSync(`${work}/media`, { recursive: true });
const m = `${work}/media`.replaceAll('\\', '/');
const ffmpeg = (...args) => spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', ...args]);
ffmpeg('-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=20', '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', `${m}/clip.mp4`);
for (const c of ['red', 'lime']) ffmpeg('-f', 'lavfi', '-i', `color=${c}:s=640x360`, '-frames:v', '1', `${m}/${c}.png`);

let app;
try {
  app = await launch(`${work}/data`);
  const dom = (expr) => app.evaluate(expr);
  const has = (sel) => dom(`!!document.querySelector(${JSON.stringify(sel)})`);
  const shot = async (name) => {
    const r = await app.shot?.();
    if (r) writeFileSync(`${work}/${name}.png`, Buffer.from(r, 'base64'));
  };
  const types = (await app.req('source.types')).types;
  const typeId = (c) => types.find((t) => t.category === c).id;
  await app.req('scene.create', { name: 'ui' });
  const sceneId = (await app.req('scene.list')).scenes.find((s) => s.name === 'ui').id;
  await app.req('scene.select', { sceneId });
  const media = (await app.req('source.create', { sceneId, type: typeId('media'), name: 'clip', settings: { local_file: `${m}/clip.mp4`, looping: true } })).itemId;
  const show = (await app.req('source.create', { sceneId, type: typeId('slideshow'), name: 'slides', settings: { files: [{ value: `${m}/red.png` }, { value: `${m}/lime.png` }] } })).itemId;
  await sleep(800);

  // media controls
  await app.req('editor.select', { sceneId, itemId: media });
  await sleep(1500);
  check('media controls appear for the selected media source', await has('[data-testid=media-controls]'));
  await dom(`document.querySelector('[data-testid=media-play]')?.click()`);
  await sleep(1200);
  check('play/pause button pauses', (await dom(`document.querySelector('[data-testid=media-controls]')?.dataset.state`)) === 'paused');
  await shot('media');

  // file list editor
  await app.req('editor.select', { sceneId, itemId: show });
  await sleep(500);
  await dom(`document.querySelector('button[aria-label="속성"]')?.click()`);
  await sleep(1500);
  const rows = () => dom(`[...document.querySelectorAll('[data-testid=prop-list-files] .prop__list-item')].map((e) => e.textContent)`);
  check('slideshow properties list the files', (await rows()).join() === 'red.png,lime.png', (await rows()).join());
  await dom(`document.querySelectorAll('[data-testid=prop-list-files] button[aria-label="아래로"]')[0]?.click()`);
  await sleep(1200);
  check('reordering a file is applied', (await rows()).join() === 'lime.png,red.png', (await rows()).join());
  await shot('list');
  await app.click('[data-testid=properties-panel] button', '확인');
  await sleep(500);

  // transition settings
  await app.req('transition.set', { type: 'swipe_transition' });
  await sleep(800);
  await app.click('[data-testid=transition-bar] button', '전환 설정');
  await sleep(1500);
  check('transition settings panel shows properties', await has('[data-testid=properties-panel] select'));
  await shot('transition');
  await dom(`(() => { const s = document.querySelector('[data-testid=properties-panel] select');
    const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    set.call(s, s.options[s.options.length - 1].value); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(1200);
  const dir = (await app.req('transition.getProperties')).properties.find((p) => p.name === 'direction');
  check('a change in the panel reaches the transition', dir?.value === dir?.items.at(-1).value, String(dir?.value));
  await app.click('[data-testid=properties-panel] button', '확인');

  // recording controls
  await app.req('recording.start');
  await sleep(2500);
  check('pause and split buttons are offered while recording', (await has('[data-testid=rec-pause]')) && (await has('[data-testid=replay-toggle]')));
  await dom(`document.querySelector('[data-testid=rec-pause]')?.click()`);
  await sleep(1200);
  check('pause button pauses the recording', (await app.req('output.list')).recording.paused === true);
  await shot('paused');
  await dom(`document.querySelector('[data-testid=rec-pause]')?.click()`);
  await sleep(1000);
  check('the same button resumes', (await app.req('output.list')).recording.paused === false);
  await app.req('recording.stop');
  await sleep(2000);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app) await app.quit();
  purgeKeys(`${work}/data`);
}
console.log(`UI passed=${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
