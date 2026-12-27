// What bundle 2 left open (WP2): undo of renaming, mixer changes and scene duplication, snapping inside a group,
// and the zoom modes of the Preview half in studio mode.
// Usage: node leftovers.mjs <new workdir>  Env: BS_PREVIEW, BS_DEV_URL (preview input is development mode only)
import { mkdirSync } from 'node:fs';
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
const near = (a, b, d = 0.6) => Math.abs(a - b) <= d;

const dev = { args: ['--dev-template', '--dev-url', process.env.BS_DEV_URL] };
let app;
try {
  app = await launch(data, dev);
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await sleep(1500);
  const undo = () => app.req('editor.undo');
  const redo = () => app.req('editor.redo');
  const state = () => app.req('editor.set', { mode: 'edit' });
  const label = async () => (await state()).undoLabel;
  const scenes = async () => (await app.req('scene.list')).scenes;

  // ---- renaming
  const scene = (await app.req('scene.create', { name: '원본' })).sceneId;
  await app.req('scene.select', { sceneId: scene });
  await sleep(600);
  const color = (await app.req('source.types')).types.find((t) => t.category === 'color').id;
  const make = async (name, argb, x, y, w = 400, h = 300, sceneId = scene) => {
    const r = await app.req('source.create', { sceneId, type: color, name, settings: { color: argb, width: w, height: h } });
    await app.req('source.setTransform', { sceneId, itemId: r.itemId, x, y });
    return r;
  };
  const a = await make('A', 4278190335, 100, 100);
  const sourceName = async () => (await app.req('source.list', { sceneId: scene })).items.find((i) => i.itemId === a.itemId).name;
  const sceneName = async () => (await scenes()).find((s) => s.id === scene).name;
  await app.req('scene.rename', { sceneId: scene, name: '새 장면' });
  check('renaming a scene is an undo step', (await label()) === 'rename');
  await undo();
  check('undo gives the scene its name back', (await sceneName()) === '원본');
  await redo();
  check('redo renames it again', (await sceneName()) === '새 장면');
  await app.req('source.rename', { sourceId: a.sourceId, name: '빨강 상자' });
  await undo();
  check('undo of a source rename', (await sourceName()) === 'A');
  await redo();
  check('redo of a source rename', (await sourceName()) === '빨강 상자');
  // a name that was taken meanwhile cannot be given back: nothing changes
  await app.req('source.rename', { sourceId: a.sourceId, name: 'Z' });
  await app.req('scene.create', { name: '빨강 상자' });
  check('a taken name is not forced back', (await undo()).applied === false || (await sourceName()) !== '빨강 상자', await sourceName());

  // ---- scene duplication
  const before = (await scenes()).map((s) => s.name).join();
  const copy = (await app.req('scene.duplicate', { sceneId: scene, name: '사본' })).sceneId;
  const copied = (await app.req('source.list', { sceneId: copy })).items.map((i) => `${i.name}:${i.itemId}`).join();
  check('duplicating a scene is an undo step', (await label()) === 'sceneAdd');
  await undo();
  check('undo removes the copy and keeps the original', (await scenes()).map((s) => s.name).join() === before && (await app.req('source.list', { sceneId: scene })).items.length === 1);
  await redo();
  const again = (await scenes()).find((s) => s.id === copy);
  check('redo brings the copy back with the same id and items', !!again && again.name === '사본' && (await app.req('source.list', { sceneId: copy })).items.map((i) => `${i.name}:${i.itemId}`).join() === copied);

  // ---- mixer
  const channel = async () => (await app.req('audio.list')).channels[0];
  const id = (await channel()).id;
  await sleep(1100);
  const start = await channel();
  for (const volumeDb of [-10, -12, -20]) await app.req('audio.setVolume', { id, volumeDb });
  check('a dragged fader is one step', (await label()) === 'audioVolume');
  await undo();
  check('undo returns the volume of before the drag', near((await channel()).volumeDb, start.volumeDb, 0.1), `${(await channel()).volumeDb} ${start.volumeDb}`);
  await redo();
  check('redo sets the last value', near((await channel()).volumeDb, -20, 0.1), `${(await channel()).volumeDb}`);
  await app.req('audio.setMuted', { id, muted: false });
  await app.req('audio.setMuted', { id, muted: true });
  await undo();
  check('each mute click is its own step', (await channel()).muted === false);
  await undo();
  check('and undone in order', (await channel()).muted === true);
  await redo();
  await redo();
  check('redone in order', (await channel()).muted === true);
  await app.req('audio.setAdvanced', { id, mono: true, syncOffsetMs: 250, tracks: [{ track: 1 }, { track: 3 }] });
  const advanced = async () => {
    const c = await channel();
    return JSON.stringify([c.mono, c.syncOffsetMs, c.tracks]);
  };
  check('advanced settings are read back', (await advanced()) === JSON.stringify([true, 250, [{ track: 1 }, { track: 3 }]]), await advanced());
  await undo();
  check('undo of the advanced settings', (await advanced()) === JSON.stringify([start.mono, start.syncOffsetMs, start.tracks]), await advanced());
  await redo();
  check('redo of the advanced settings', (await advanced()) === JSON.stringify([true, 250, [{ track: 1 }, { track: 3 }]]));

  // ---- snapping inside a group
  const edit = (await app.req('scene.create', { name: '그룹 편집' })).sceneId;
  await app.req('scene.select', { sceneId: edit });
  await sleep(800);
  const g1 = await make('G1', 4278190335, 200, 200, 300, 200, edit);
  const g2 = await make('G2', 4278255360, 800, 200, 300, 200, edit);
  await app.req('source.group', { sceneId: edit, name: '묶음', itemIds: [{ itemId: g1.itemId }, { itemId: g2.itemId }] });
  const group = (await app.req('source.list', { sceneId: edit })).items.find((i) => i.isGroup);
  const inner = (await app.req('source.list', { sceneId: edit })).items.find((i) => i.isGroup).children;
  const one = inner.find((c) => c.name === 'G1');
  const tf = (item, sceneId = group.sourceId) => app.req('source.getTransform', { sceneId, itemId: item.itemId });
  const input = (kind, x, y, extra = {}) => app.req('diag.previewInput', { kind, x, y, button: 0, ...extra });
  const click = async (x, y, extra = {}) => {
    await input('down', x, y, extra);
    await input('up', x, y, extra);
    await sleep(200);
  };
  const drag = async (from, to, extra = {}) => {
    await input('down', from[0], from[1], extra);
    await input('move', (from[0] + to[0]) / 2, (from[1] + to[1]) / 2, extra);
    await input('move', to[0], to[1], extra);
    await input('up', to[0], to[1], extra);
    await sleep(250);
  };
  await app.req('editor.set', { snap: true, snapScreen: true, snapCenter: true, snapSources: true, snapDistance: 10 });
  const boxes = await app.req('diag.checkBoxes');
  const reach = (10 * boxes.scale) / Math.min(boxes.previewWidth / 1920, boxes.previewHeight / 1080);
  const off = Math.max(2, reach / 2);
  await app.req('editor.select', { sceneId: group.sourceId, itemId: one.itemId });
  let ed = await state();
  check('an item inside the group is selected', ed.itemId === one.itemId && ed.sceneId === group.sourceId, JSON.stringify([ed.sceneId, ed.itemId]));
  const canvasX = async () => (await tf(group, edit)).x + (await tf(one)).x;
  // G1 covers canvas 200..500; G2 starts at 800: its right edge goes to just before it
  await drag([350, 300], [350 + 300 - off, 300]);
  check('inside a group a moved item snaps to its neighbour', near(await canvasX(), 500, 1), `${await canvasX()}`);
  await undo();
  await app.req('editor.select', { sceneId: group.sourceId, itemId: one.itemId });
  await drag([350, 300], [350 - 200 + off, 300]);
  check('and to the edge of the screen', near(await canvasX(), 0, 1), `${await canvasX()}`);
  await undo();
  await app.req('editor.select', { sceneId: group.sourceId, itemId: one.itemId });
  await drag([350, 300], [350 - 200 + off, 300], { ctrl: true });
  check('Ctrl holds it off inside a group too', near(await canvasX(), off, 2), `${await canvasX()}`);
  await undo();
  await app.req('editor.select', { sceneId: group.sourceId, itemId: one.itemId });
  await drag([500, 300], [800 - off, 300]); // the right edge handle towards G2's left edge
  let t = await tf(one);
  check('a resized edge snaps inside a group', near((await tf(group, edit)).x + t.x + t.width, 800, 1), `${(await tf(group, edit)).x + t.x + t.width}`);
  await undo();

  // ---- studio mode: the zoom modes of the Preview half
  await app.req('studio.set', { enabled: true });
  await app.req('studio.setPreview', { sceneId: edit });
  await sleep(800);
  const main = () => win(app.proc.pid, 'list').find((w) => w.children.length > 0);
  const shot = (name) => win(app.proc.pid, 'shot', main().hwnd, `${work}/${name}.png`);
  shot('studio-fit');
  check('canvas scale is accepted in studio mode', (await app.raw('preview.zoom', { mode: 'canvas' })).ok);
  await sleep(500);
  shot('studio-canvas');
  check('output scale is accepted in studio mode', (await app.raw('preview.zoom', { mode: 'output' })).ok);
  check('2x zoom is accepted in studio mode', (await app.raw('preview.zoom', { mode: 'window' })).ok && (await app.raw('preview.zoom', { zoom: 2 })).ok);
  await sleep(500);
  shot('studio-zoom2');
  await app.req('preview.zoom', { zoom: 1, panX: 0, panY: 0 });
  await app.req('studio.set', { enabled: false });
  await app.quit();
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) await app.quit();
  purgeKeys(data);
  console.log(`LEFTOVERS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
