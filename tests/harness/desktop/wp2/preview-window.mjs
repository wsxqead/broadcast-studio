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
  const own = () => win(app.proc.pid, 'list').find((w) => /OnframePreviewWindow/.test(w.class));
  const shown = own();
  win(app.proc.pid, 'min', shown.hwnd);
  await sleep(800);
  await app.req('preview.detach', { detached: true });
  await sleep(800);
  const restored = own();
  check('asking again brings a minimized preview window back', restored.rect[0] > -30000 && restored.rect[2] === shown.rect[2], JSON.stringify(restored.rect));

  await app.req('preview.detach', { detached: false });
  await sleep(1500);
  const back = await app.req('preview.setBounds', await where());
  check('it comes back to the same place', !back.detached && back.x === before.x && back.y === before.y && back.width === before.width && back.height === before.height, JSON.stringify(back));
  // its own right-click menu: a Windows menu with the entries of the in-page one
  await app.req('preview.detach', { detached: true });
  await sleep(1200);
  const first = (await app.req('scene.list')).scenes[0];
  await app.req('scene.create', { name: 'blank' });
  await app.req('scene.select', { sceneId: (await app.req('scene.list')).scenes.find((s) => s.name === 'blank').id });
  await sleep(800);
  await app.req('diag.previewInput', { kind: 'down', x: 100, y: 100, button: 2 });
  await app.req('diag.previewInput', { kind: 'up', x: 100, y: 100, button: 2 });
  await sleep(1000);
  const all = win(app.proc.pid, 'list');
  const popup = all.find((w) => w.class === '#32768');
  check('a right click in that window opens a menu', !!popup, all.map((w) => w.class).join());
  win(app.proc.pid, 'keys', own().hwnd, 40, 13); // down, enter: the first entry is the first scene
  await sleep(1500);
  check('choosing an entry does what it says', (await app.req('scene.list')).currentSceneId === first.id);

  // moved and resized, it comes back there, also after a restart
  win(app.proc.pid, 'move', own().hwnd, 300, 200, 720, 450);
  await sleep(500);
  const placed = own().rect;
  await app.req('preview.detach', { detached: false });
  await app.req('preview.detach', { detached: true });
  await sleep(800);
  check('it reopens where it was left', JSON.stringify(own().rect) === JSON.stringify(placed), `${placed} / ${own().rect}`);
  await app.quit();
  app = await launch(data, { args: ['--dev-template', '--dev-url', process.env.BS_DEV_URL] });
  await sleep(2000);
  await app.req('preview.setBounds', await where());
  await app.req('preview.detach', { detached: true });
  await sleep(1000);
  check('also after a restart', JSON.stringify(own().rect) === JSON.stringify(placed), `${placed} / ${own().rect}`);
  await app.req('preview.detach', { detached: false });
  await sleep(500);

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
