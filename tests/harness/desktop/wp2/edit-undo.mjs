// Per-scene and quick transitions, preview zoom, commands on several items, and undo of adding,
// removing, property and filter changes.
// Usage: node edit-undo.mjs <new workdir>  Env: BS_PREVIEW
import { mkdirSync, readFileSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const log = () => readFileSync(`${data}/logs/desktop.log`, 'utf8');

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await sleep(1500);
  const scene = (await app.req('scene.list')).currentSceneId;
  const items = async () => (await app.req('source.list', { sceneId: scene })).items;
  const names = async () => (await items()).map((i) => i.name).join('|');
  const undo = () => app.req('editor.undo');
  const redo = () => app.req('editor.redo');

  // adding and removing
  const start = await names();
  const made = await app.req('source.create', { sceneId: scene, type: 'color_source_v3', name: 'box', settings: { width: 320, height: 180 } });
  const added = await names();
  await undo();
  check('undo takes an added source away', (await names()) === start && !(await app.req('source.listAll')).sources.some((s) => s.name === 'box'), await names());
  await redo();
  check('redo brings it back', (await names()) === added);
  let box = (await items()).find((i) => i.name === 'box');
  await app.req('filter.add', { sourceId: made.sourceId, type: 'color_filter_v2', name: 'tint' });
  const filters = async () => (await app.req('filter.list', { sourceId: made.sourceId })).filters.map((f) => f.name).join();
  check('a filter is added', (await filters()) === 'tint');
  await sleep(1200);
  await app.req('source.setProperties', { sourceId: made.sourceId, settings: { width: 640 } });
  const width = async () => (await app.req('source.getProperties', { sourceId: made.sourceId })).properties.find((p) => p.name === 'width').value;
  check('a property is changed', (await width()) === 640, String(await width()));
  await undo();
  check('undo restores the property and keeps the filter', (await width()) === 320 && (await filters()) === 'tint', `${await width()} ${await filters()}`);
  await undo();
  check('the next undo removes the filter', (await filters()) === '');
  await redo();
  await redo();
  check('redo restores both', (await width()) === 640 && (await filters()) === 'tint');
  // pasted filters are part of the history too
  await app.req('source.copyFilters', { sourceId: made.sourceId });
  await app.req('filter.remove', { sourceId: made.sourceId, name: 'tint' });
  await sleep(1200);
  await app.req('source.pasteFilters', { sourceId: made.sourceId });
  check('the copied filter is pasted', (await filters()) === 'tint', await filters());
  await undo();
  check('undo takes the pasted filter away', (await filters()) === '', await filters());
  await redo();
  check('redo brings the pasted filter back', (await filters()) === 'tint', await filters());

  // several items at once
  const before = await names();
  box = (await items()).find((i) => i.name === 'box');
  const other = (await items()).filter((i) => i.name !== 'box').slice(-1)[0];
  const ids = [{ itemId: box.itemId }, { itemId: other.itemId }];
  await app.req('source.moveMany', { sceneId: scene, itemIds: ids, to: 'bottom' });
  const moved = await names();
  check('two items move to the bottom together', moved !== before && (await items()).slice(-2).every((i) => [box.name, other.name].includes(i.name)), moved);
  await undo();
  check('one undo puts the order back', (await names()) === before, await names());
  const pick = (await items()).filter((i) => [box.name, other.name].includes(i.name)).map((i) => ({ itemId: i.itemId }));
  await app.req('source.removeMany', { sceneId: scene, itemIds: pick });
  check('both are removed', (await items()).length === before.split('|').length - 2);
  await undo();
  check('one undo restores both with their settings and filter', (await names()) === before && (await width()) === 640 && (await filters()) === 'tint', await names());

  // transitions
  const second = (await app.req('scene.create', { name: 'second' })).sceneId;
  await app.req('scene.setTransition', { sceneId: second, type: 'cut_transition', durationMs: 150 });
  const listed = (await app.req('scene.list')).scenes.find((s) => s.id === second);
  check('a scene keeps its own transition', listed.transition === 'cut_transition' && listed.transitionMs === 150, JSON.stringify(listed));
  check('an unknown transition is refused', !(await app.raw('scene.setTransition', { sceneId: second, type: 'nope', durationMs: 300 })).ok);
  await app.req('scene.select', { sceneId: second });
  await sleep(900);
  check('switching to it uses that transition', /transition started \(cut_transition 150 ms\)/.test(log()));
  check('the collection default is unchanged', (await app.req('transition.list')).type === 'fade_transition');
  await app.req('scene.select', { sceneId: scene });
  await sleep(900);
  check('a scene without one uses the default', /transition started \(fade_transition 300 ms\)/.test(log()));
  await app.req('studio.set', { enabled: true });
  await app.req('studio.setPreview', { sceneId: second });
  await app.req('studio.transition', { type: 'fade_transition', durationMs: 450 });
  await sleep(1200);
  check('a quick transition is used once', /transition started \(fade_transition 450 ms\)/.test(log()) && (await app.req('scene.list')).currentSceneId === second);
  await app.req('studio.set', { enabled: false });

  // preview zoom
  let z = await app.req('preview.zoom', { zoom: 2, panX: 100000, panY: 0 });
  check('zoom is applied and the offset stays on the picture', z.zoom === 2 && z.panX > 0 && z.panX < 4000, JSON.stringify(z));
  z = await app.req('preview.zoom', { zoom: 100 });
  check('zoom is limited to 8x', z.zoom === 8, JSON.stringify(z));
  z = await app.req('preview.zoom', { zoom: 1 });
  check('fit drops the offset', z.zoom === 1 && z.panX === 0 && z.panY === 0, JSON.stringify(z));

  await app.quit();
  app = await launch(data);
  const after = (await app.req('scene.list')).scenes.find((s) => s.id === second);
  check('the scene transition is saved', after.transition === 'cut_transition' && after.transitionMs === 150);
  await app.quit();
  app = undefined;
} catch (err) {
  check('run', false, err.message);
} finally {
  if (app) await app.quit().catch(() => {});
  try {
    await purgeKeys(data);
  } catch {
    /* test keys only */
  }
}
console.log(`EDITUNDO passed=${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
