// The preview in its own window: it renders there, dragging still edits, the UI says where it went, and it
// comes back to the same place. Closing the program while it is detached is clean.
// Usage: node preview-window.mjs <new workdir>  Env: BS_PREVIEW, BS_DEV_URL (running UI dev server: preview
// mouse input is development mode only)
import { mkdirSync, readFileSync } from 'node:fs';
import { launch, sleep, purgeKeys, win } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

let app;
try {
  app = await launch(data, { args: ['--dev-template', '--dev-url', process.env.BS_DEV_URL] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await sleep(2000);
  const slot = `document.querySelector('[data-testid=preview-slot]').textContent`;
  const where = async () => app.evaluate(`(() => { const r = document.querySelector('[data-testid=preview-slot]').getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height, visible: true, occlusions: [] }; })()`);
  const before = await app.req('preview.setBounds', await where());
  await app.click('[data-testid=preview-detach]');
  await sleep(1500);
  const away = await app.req('preview.setBounds', await where());
  check('the preview moves to its own window', away.detached && away.width > before.width / 4 && (await app.evaluate(slot)).length > 5, `${JSON.stringify(before)} -> ${JSON.stringify(away)}`);
  const windows = JSON.stringify(win(app.proc.pid, 'list'));
  check('a second top-level window is there', /미리보기|Preview/.test(windows), windows.slice(0, 300));
  const scene = (await app.req('scene.list')).currentSceneId;
  const items = (await app.req('source.list', { sceneId: scene })).items;
  // the topmost item that has a picture (a sound source has none to drag)
  let item;
  for (const i of items) {
    const t = await app.raw('source.getTransform', { sceneId: scene, itemId: i.itemId });
    if (t.ok && t.result.sourceWidth > 0) {
      item = i;
      break;
    }
  }
  const transform = () => app.req('source.getTransform', { sceneId: scene, itemId: item.itemId });
  await app.req('source.setTransform', { sceneId: scene, itemId: item.itemId, x: 200, y: 200, scaleX: 0.3, scaleY: 0.3 });
  const t0 = await transform();
  const cx = t0.x + t0.width / 2;
  const cy = t0.y + t0.height / 2;
  await app.req('diag.previewInput', { kind: 'down', x: cx, y: cy });
  for (let i = 1; i <= 5; i++) await app.req('diag.previewInput', { kind: 'move', x: cx + i * 40, y: cy + i * 20 });
  await app.req('diag.previewInput', { kind: 'up', x: cx + 200, y: cy + 100 });
  await sleep(500);
  const t1 = await transform();
  check('dragging in that window moves the item', t1.x - t0.x > 100 && t1.y - t0.y > 50, `${item.name} ${t0.width}x${t0.height} ${t0.x},${t0.y} -> ${t1.x},${t1.y}`);
  await app.req('preview.detach', { detached: false });
  await sleep(1500);
  const back = await app.req('preview.setBounds', await where());
  check('it comes back to the same place', !back.detached && back.x === before.x && back.y === before.y && back.width === before.width && back.height === before.height, JSON.stringify(back));
  for (let i = 0; i < 3; i++) {
    await app.req('preview.detach', { detached: true });
    await app.req('preview.detach', { detached: false });
  }
  await app.req('preview.detach', { detached: true });
  await sleep(500);
  await app.quit();
  check('closes normally while detached', app.exit === 0, `${app.exit}`);
  const log = readFileSync(`${data}/logs/desktop.log`, 'utf8');
  check('the display is destroyed and nothing is left', /preview: obs_display destroyed/.test(log) && /late bnum_allocs=0/.test(log));
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`PREVIEWWINDOW passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
