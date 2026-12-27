// Scenes and sources editing (WP2 bundle 2): undo of show/hide, color label, group removal and scene removal,
// deleting several scenes at once, grid view, dropped files, missing files of filters and slideshows.
// Usage: node edit-scenes.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys, win } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const media = `${work}/media`;
mkdirSync(media, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const ffmpeg = (...args) => spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', ...args]);
const picture = (name, color) => {
  ffmpeg('-f', 'lavfi', '-i', `color=c=${color}:s=64x36`, '-frames:v', '1', `${media}/${name}`);
  return `${media}/${name}`;
};

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await sleep(1500);
  const scenes = async () => (await app.req('scene.list')).scenes;
  const scene = (await app.req('scene.list')).currentSceneId;
  const items = async (s = scene) => (await app.req('source.list', { sceneId: s })).items;
  const undo = () => app.req('editor.undo');
  const redo = () => app.req('editor.redo');
  const label = async () => (await app.req('editor.set', { mode: 'edit' })).undoLabel;

  // ---- show/hide and color label
  const text = (await items()).find((i) => i.type.startsWith('text'));
  const at = { sceneId: scene, itemId: text.itemId };
  const now = async () => (await items()).find((i) => i.itemId === text.itemId);
  await app.req('source.setVisible', { ...at, visible: false });
  check('hiding is an undo step', (await label()) === 'visibility');
  await undo();
  check('undo shows it again', (await now()).visible === true);
  await redo();
  check('redo hides it', (await now()).visible === false);
  await undo();
  await app.req('source.setItemExtras', { ...at, color: 'green', showTransition: 'fade_transition', durationMs: 500 });
  await undo();
  let it = await now();
  check('undo removes the color and the show transition', it.color === '' && it.showTransition === '', JSON.stringify([it.color, it.showTransition]));
  await redo();
  it = await now();
  check('redo puts them back', it.color === 'green' && it.showTransition === 'fade_transition' && it.transitionMs === 500);

  // ---- group removal
  const image = (await items()).find((i) => i.type === 'image_source');
  await app.req('source.group', { sceneId: scene, name: '묶음', itemIds: [{ itemId: text.itemId }, { itemId: image.itemId }] });
  let group = (await items()).find((i) => i.isGroup);
  const videoFilter = (await app.req('filter.list', { sourceId: group.sourceId })).types.find((t) => t.id.startsWith('color_filter'));
  await app.req('filter.add', { sourceId: group.sourceId, type: videoFilter.id, name: '그룹 색' });
  await app.req('source.setLocked', { sceneId: scene, itemId: group.itemId, locked: true });
  const childrenBefore = group.children.map((c) => `${c.name}:${c.itemId}`).join();
  await app.req('source.remove', { sceneId: scene, itemId: group.itemId });
  check('the group is gone', !(await items()).some((i) => i.isGroup || i.name === text.name));
  await undo();
  group = (await items()).find((i) => i.isGroup);
  check('undo brings the group back with its items', !!group && group.children.map((c) => `${c.name}:${c.itemId}`).join() === childrenBefore, `${childrenBefore} -> ${group?.children.map((c) => `${c.name}:${c.itemId}`)}`);
  check('its lock and filter are back', !!group && group.locked === true && (await app.req('filter.list', { sourceId: group.sourceId })).filters.map((f) => f.name).join() === '그룹 색');
  await redo();
  check('redo removes it again', !(await items()).some((i) => i.isGroup));
  await undo();

  // ---- scene removal
  const second = (await app.req('scene.duplicate', { sceneId: scene, name: '둘째' })).sceneId;
  const third = (await app.req('scene.create', { name: '셋째' })).sceneId;
  await app.req('source.create', { sceneId: third, type: (await app.req('source.types')).types.find((t) => t.category === 'color').id, name: '셋째 색' });
  await app.req('source.addExisting', { sceneId: third, sourceId: second }); // the third shows the second
  await app.req('scene.setTransition', { sceneId: third, type: 'cut_transition', durationMs: 300 });
  await app.req('scene.select', { sceneId: third });
  await sleep(600);
  const order = async () => (await scenes()).map((s) => s.name).join();
  const orderBefore = await order();
  const thirdBefore = (await items(third)).map((i) => `${i.name}:${i.itemId}:${i.visible}`).join();
  await app.req('scene.remove', { sceneId: third });
  check('the scene is removed', !(await scenes()).some((s) => s.id === third));
  await undo();
  await sleep(600);
  const back = (await scenes()).find((s) => s.id === third);
  check('undo restores the scene in its place', !!back && (await order()) === orderBefore, `${orderBefore} -> ${await order()}`);
  check('with its items, ids and nested scene', (await items(third)).map((i) => `${i.name}:${i.itemId}:${i.visible}`).join() === thirdBefore);
  check('its own transition is back', back?.transition === 'cut_transition');
  check('it is on Program again', (await app.req('scene.list')).currentSceneId === third);
  const added = await app.req('source.create', { sceneId: third, type: (await app.req('source.types')).types.find((t) => t.category === 'color').id, name: '새 색' });
  check('a new item gets a number of its own', !thirdBefore.includes(`:${added.itemId}:`), `${added.itemId} in ${thirdBefore}`);
  await undo(); // the added source

  // several at once: the second is shown by the third, so it goes after it
  const many = await app.req('scene.removeMany', { sceneIds: [{ sceneId: second }, { sceneId: third }] });
  check('two scenes are deleted together', many.removed === 2 && many.kept === 0, JSON.stringify(many));
  await undo();
  await sleep(600);
  check('one undo brings both back', (await order()) === orderBefore && (await items(third)).map((i) => `${i.name}:${i.itemId}:${i.visible}`).join() === thirdBefore, await order());
  await redo();
  check('redo deletes both', !(await scenes()).some((s) => s.id === second || s.id === third));
  await undo();
  await sleep(600);
  const all = (await scenes()).map((s) => ({ sceneId: s.id }));
  const most = await app.req('scene.removeMany', { sceneIds: all });
  check('the last scene is never deleted', (await scenes()).length === 1 && most.kept === 1, JSON.stringify(most));
  await undo();
  await sleep(600);
  await app.req('scene.select', { sceneId: scene });
  await sleep(600);

  // ---- grid view and Ctrl+click in the scene list
  await app.evaluate(`(() => { const b = [...document.querySelectorAll('[data-testid=scene-list] button')]; b[1].dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })); })()`);
  await sleep(300);
  check('Ctrl+click picks a second scene without switching', (await app.evaluate(`document.querySelectorAll('[data-testid=scene-list] [data-picked]').length`)) === 1 && (await app.req('scene.list')).currentSceneId === scene);
  await app.evaluate(`document.querySelectorAll('[data-testid=scene-list] button')[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 200 }))`);
  await sleep(300);
  check('the menu offers to delete both', await app.evaluate(`[...document.querySelectorAll('[role=menuitem],[role=menuitemradio]')].some((e) => /2/.test(e.textContent) && /삭제|Delete/.test(e.textContent))`));
  await app.evaluate(`[...document.querySelectorAll('[role=menuitem],[role=menuitemradio]')].find((e) => /그리드|Grid/.test(e.textContent))?.click()`);
  await sleep(300);
  check('the list is shown as a grid', await app.evaluate(`getComputedStyle(document.querySelector('[data-testid=scene-list]')).display === 'grid'`));

  // ---- dropped files (a real drop through the page, then the command for the rest)
  const red = picture('dropped-red.png', 'red');
  writeFileSync(`${media}/notes.txt`, 'dropped text');
  writeFileSync(`${media}/unknown.xyz`, 'x');
  const target = await app.evaluate(`(() => { const r = document.querySelector('[data-testid=source-list]').getBoundingClientRect(); return { x: r.left + 20, y: r.top + 10 }; })()`);
  const drag = { items: [], files: [red], dragOperationsMask: 1 };
  const before = (await items()).length;
  for (const type of ['dragEnter', 'dragOver', 'drop']) await app.cdp('Input.dispatchDragEvent', { type, x: target.x, y: target.y, data: drag });
  await sleep(1500);
  const dropped = (await items()).find((i) => i.name === 'dropped-red');
  check('a dropped picture becomes an image source', !!dropped && dropped.type === 'image_source' && (await items()).length === before + 1, JSON.stringify((await items()).map((i) => i.name)));
  await undo();
  check('one undo takes it out', (await items()).length === before);
  const more = await app.req('source.addFiles', { sceneId: scene, paths: [{ path: `${media}/notes.txt` }, { path: `${media}/unknown.xyz` }, { path: `${media}/none.png` }] });
  check('a text file is added, others are skipped', more.added.length === 1 && more.skipped === 2, JSON.stringify(more));
  check('an unsupported file alone is refused', !(await app.raw('source.addFiles', { sceneId: scene, paths: [{ path: `${media}/unknown.xyz` }] })).ok);
  await undo();
  check('the files are untouched', existsSync(red) && existsSync(`${media}/notes.txt`) && existsSync(`${media}/unknown.xyz`));

  // ---- missing files of a filter and of a slideshow
  const lut = picture('mask.png', 'white');
  const slideA = picture('slide-a.png', 'blue');
  const slideB = picture('slide-b.png', 'yellow');
  const types = (await app.req('source.types')).types;
  const show = await app.req('source.create', { sceneId: scene, type: types.find((t) => t.category === 'slideshow').id, name: '슬라이드', settings: { files: [{ value: slideA }, { value: slideB }] } });
  const colorSource = await app.req('source.create', { sceneId: scene, type: types.find((t) => t.category === 'color').id, name: '마스크 색' });
  const mask = (await app.req('filter.list', { sourceId: colorSource.sourceId })).types.find((t) => t.id.startsWith('mask_filter'));
  await app.req('filter.add', { sourceId: colorSource.sourceId, type: mask.id, name: '마스크' });
  await app.req('source.setProperties', { sourceId: colorSource.sourceId, filter: '마스크', settings: { image_path: lut } });
  check('nothing is missing yet', (await app.req('source.missingFiles')).items.length === 0);
  await sleep(1500);
  await app.req('source.remove', { sceneId: scene, itemId: show.itemId }); // releases the files
  await undo();
  await sleep(1500);
  mkdirSync(`${media}/moved`, { recursive: true });
  let moved = true;
  for (const f of ['mask.png', 'slide-b.png']) {
    try { renameSync(`${media}/${f}`, `${media}/moved/${f}`); } catch (e) { moved = false; console.log(`INFO rename ${f}: ${e.message}`); }
  }
  let missing = (await app.req('source.missingFiles')).items;
  check('the filter file and the slideshow entry are listed', moved && missing.length === 2 && missing.some((m) => m.filterName === '마스크') && missing.some((m) => m.index === 1), JSON.stringify(missing));
  const slide = missing.find((m) => m.index === 1);
  check('only a listed entry can be relinked', !(await app.raw('source.relinkFile', { sourceId: slide.sourceId, property: 'files', index: 0, path: red })).ok);
  await app.req('source.relinkFile', { sourceId: slide.sourceId, property: slide.property, index: slide.index, path: `${media}/moved/slide-b.png` });
  missing = (await app.req('source.missingFiles')).items;
  check('one slideshow entry is relinked', missing.length === 1 && missing[0].filterName === '마스크', JSON.stringify(missing));
  const found = await app.req('source.relinkFolder', { folder: `${media}/moved` });
  check('the rest is found by name in a folder', found.relinked === 1 && (await app.req('source.missingFiles')).items.length === 0, JSON.stringify(found));
  check('no file was moved or removed by the app', existsSync(`${media}/moved/mask.png`) && existsSync(`${media}/slide-a.png`));
  const main = win(app.proc.pid, 'list').find((w) => w.children.length > 0);
  if (main) win(app.proc.pid, 'shot', main.hwnd, `${work}/scenes.png`);

  const kept = { order: await order(), names: (await items()).map((i) => `${i.name}:${i.visible}:${i.color ?? ''}`).join() };
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
  app = await launch(data, { args: ['--dev-template'] });
  await sleep(1000);
  check('everything is kept after a restart', (await order()) === kept.order && (await items()).map((i) => `${i.name}:${i.visible}:${i.color ?? ''}`).join() === kept.names, `${kept.names} -> ${(await items()).map((i) => `${i.name}:${i.visible}:${i.color ?? ''}`)}`);
  check('no file is missing after the restart', (await app.req('source.missingFiles')).items.length === 0);
  await app.quit();
  check('closes normally again', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`EDITSCENES passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
