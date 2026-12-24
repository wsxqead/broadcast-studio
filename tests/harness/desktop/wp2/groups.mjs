// Groups, nested scenes, copy/paste and blending (WP2), judged on the recorded picture, then again after a
// restart. Own data folder, desktop sound muted. Usage: node groups.mjs <new workdir>  Env: BS_PREVIEW,
// BS_FFMPEG_BIN, BS_DEV_URL (running UI dev server: preview mouse/keyboard input is development mode only)
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const m = `${work}/media`;
mkdirSync(m, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const ffmpeg = (...args) => {
  const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', ...args], { maxBuffer: 256 << 20 });
  if (p.status !== 0) throw new Error(`ffmpeg: ${p.stderr}`);
  return p.stdout;
};
for (const [n, c] of [['red', 'red'], ['green', 'lime'], ['blue', 'blue']]) ffmpeg('-f', 'lavfi', '-i', `color=${c}:s=960x540`, '-frames:v', '1', `${m}/${n}.png`);
const W = 64;
const H = 36;
/** The last frame of a recording as four quadrant colours: top left, top right, bottom left, bottom right. */
const quads = (file) => {
  const raw = ffmpeg('-sseof', '-0.4', '-i', file, '-frames:v', '1', '-vf', `scale=${W}:${H}:flags=neighbor`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
  return [[16, 9], [48, 9], [16, 27], [48, 27]]
    .map(([x, y]) => {
      const [r, g, b] = [0, 1, 2].map((c) => raw[(y * W + x) * 3 + c] > 140);
      return r && g && !b ? 'y' : r && !g && !b ? 'r' : g && !r && !b ? 'g' : b && !r && !g ? 'b' : !r && !g && !b ? 'k' : '?';
    })
    .join('');
};

const data = `${work}/data`;
const dev = { args: ['--dev-template', '--dev-url', process.env.BS_DEV_URL] };
let app;
try {
  app = await launch(data, dev);
  for (const c of (await app.req('audio.list')).channels.filter((x) => x.id.startsWith('global:'))) await app.req('audio.setMuted', { id: c.id, muted: true });
  await app.req('transition.set', { type: 'cut_transition' });
  const state = async () => (await app.req('output.list')).recording.state;
  const picture = async () => {
    await sleep(500);
    const { path } = await app.req('recording.start');
    for (let i = 0; i < 40 && (await state()) !== 'Streaming'; i++) await sleep(100);
    await sleep(900);
    await app.req('recording.stop');
    for (let i = 0; i < 60 && (await state()) !== 'Idle'; i++) await sleep(100);
    await sleep(300);
    return quads(path);
  };
  const image = (await app.req('source.types')).types.find((t) => t.category === 'image').id;
  const sceneNamed = async (name) => {
    await app.req('scene.create', { name });
    return (await app.req('scene.list')).scenes.find((s) => s.name === name).id;
  };
  const items = async (sceneId) => (await app.req('source.list', { sceneId })).items;
  const add = async (sceneId, name, file) => (await app.req('source.create', { sceneId, type: image, name, settings: { file: `${m}/${file}.png` } })).itemId;
  const place = (sceneId, itemId, x, y) => app.req('source.setTransform', { sceneId, itemId, x, y });
  const show = async (sceneId) => app.req('scene.select', { sceneId });
  const errorOf = async (cmd, params) => {
    const r = await app.raw(cmd, params);
    return r.ok ? '' : r.error.message;
  };

  const main = await sceneNamed('main');
  await show(main);
  const red = await add(main, 'red', 'red');
  const green = await add(main, 'green', 'green');
  await place(main, green, 960, 0);
  const before = await picture();
  check('two pictures side by side', before === 'rgkk', before);

  // ---- group
  const g = await app.req('source.group', { sceneId: main, itemIds: [{ itemId: red }, { itemId: green }], name: 'pair' });
  let list = await items(main);
  check('grouped: one item with two children', list.length === 1 && list[0].isGroup && list[0].children.length === 2, JSON.stringify(list.map((i) => [i.name, i.children?.length])));
  check('grouping does not move anything', (await picture()) === 'rgkk');
  check('a group is not a scene', !(await app.req('scene.list')).scenes.some((s) => s.id === g.groupId) && (await errorOf('scene.select', { sceneId: g.groupId })) !== '');
  await place(main, g.itemId, 0, 540);
  const moved = await picture();
  check('moving the group moves both', moved === 'kkrg', moved);
  const child = (await items(main))[0].children.find((c) => c.name === 'green');
  await app.req('source.setVisible', { sceneId: g.groupId, itemId: child.itemId, visible: false });
  const hidden = await picture();
  check('hiding an item inside the group', hidden === 'kkrk', hidden);
  await app.req('source.setVisible', { sceneId: g.groupId, itemId: child.itemId, visible: true });
  check('a group cannot go into a group', /group_in_group/.test(await errorOf('source.group', { sceneId: main, itemIds: [{ itemId: g.itemId }], name: 'x' })));

  // ---- out of the group and back
  const blue = await add(main, 'blue', 'blue');
  await place(main, blue, 960, 0);
  await app.req('source.moveToGroup', { sceneId: main, groupItemId: g.itemId, itemId: blue });
  list = await items(main);
  check('an item can be moved into the group', list.length === 1 && list[0].children.length === 3, `${list.length} ${list[0].children?.length}`);
  const inside = await picture();
  check('and stays where it was', inside === 'kbrg', inside);
  const blueChild = list[0].children.find((c) => c.name === 'blue');
  await app.req('source.removeFromGroup', { sceneId: main, groupItemId: g.itemId, itemId: blueChild.itemId });
  list = await items(main);
  const out = await picture();
  check('and out again, still in place', list.length === 2 && out === 'kbrg', `${list.length} ${out}`);
  await app.req('source.remove', { sceneId: main, itemId: list.find((i) => i.name === 'blue').itemId });

  await app.req('source.ungroup', { sceneId: main, itemId: g.itemId });
  list = await items(main);
  const flat = await picture();
  check('ungrouping keeps the places', list.length === 2 && !list.some((i) => i.isGroup) && flat === 'kkrg', `${list.length} ${flat}`);
  const again = await app.req('source.group', { sceneId: main, itemIds: list.map((i) => ({ itemId: i.itemId })), name: 'pair2' });

  // ---- copy and paste
  const other = await sceneNamed('other');
  await app.req('source.copy', { sceneId: main, itemId: again.itemId });
  const ref = await app.req('source.paste', { sceneId: other, independent: false });
  await show(other);
  const pasted = await picture();
  check('a pasted group reference looks the same', pasted === 'kkrg', pasted);
  check('a group cannot be pasted as a new copy', /not_duplicable/.test(await errorOf('source.paste', { sceneId: other, independent: true })));
  await app.req('source.remove', { sceneId: other, itemId: ref.itemId });
  check('removing one use keeps the group of the other scene', (await items(main))[0].children.length === 2);

  const flatScene = await sceneNamed('flat');
  await show(flatScene);
  const one = await add(flatScene, 'one', 'red');
  await app.req('source.copy', { sceneId: flatScene, itemId: one });
  const copy = await app.req('source.paste', { sceneId: flatScene, independent: true });
  await place(flatScene, copy.itemId, 960, 0);
  const same = await app.req('source.paste', { sceneId: flatScene, independent: false });
  await place(flatScene, same.itemId, 0, 540);
  const source = (await items(flatScene)).find((i) => i.itemId === one).sourceId;
  await app.req('source.setProperties', { sourceId: source, settings: { file: `${m}/green.png` } });
  const refs = await picture();
  check('a reference follows the original, a new copy does not', refs === 'grgk', refs);
  await app.req('source.copy', { sceneId: flatScene, itemId: same.itemId });
  await app.req('source.pasteTransform', { sceneId: flatScene, itemId: copy.itemId });
  const t = await app.req('source.getTransform', { sceneId: flatScene, itemId: copy.itemId });
  check('pasting position and size', t.x === 0 && t.y === 540, `${t.x},${t.y}`);
  await place(flatScene, copy.itemId, 960, 0);

  await app.req('filter.add', { sourceId: source, type: 'color_key_filter_v2', name: 'key' });
  await app.req('source.setProperties', { sourceId: source, filter: 'key', settings: { key_color_type: 'green' } });
  await app.req('source.copyFilters', { sourceId: source });
  const copySource = (await items(flatScene)).find((i) => i.itemId === copy.itemId).sourceId;
  await app.req('source.pasteFilters', { sourceId: copySource });
  const keyed = await app.req('filter.list', { sourceId: copySource });
  check('pasted filters are on the other source', keyed.filters.length === 1 && keyed.filters[0].type.startsWith('color_key'), JSON.stringify(keyed.filters.map((f) => f.type)));
  const keyedPicture = await picture();
  check('and have their effect (green keyed out, red stays)', keyedPicture === 'krkk', keyedPicture);

  // ---- blending: green over red
  const mix = await sceneNamed('mix');
  await show(mix);
  await add(mix, 'under', 'red');
  const over = await add(mix, 'over', 'green');
  check('normal blending covers', (await picture()) === 'gkkk');
  await app.req('source.setBlend', { sceneId: mix, itemId: over, mode: 'additive' });
  const added = await picture();
  check('additive: red plus green is yellow', added === 'ykkk', added);
  await app.req('source.setBlend', { sceneId: mix, itemId: over, mode: 'multiply', method: 'srgb_off', scaleFilter: 'lanczos' });
  const multiplied = await picture();
  check('multiply: red times green is black', multiplied === 'kkkk', multiplied);
  check('an unknown blend name is refused', (await errorOf('source.setBlend', { sceneId: mix, itemId: over, mode: 'xor' })) !== '');
  await app.req('source.setBlend', { sceneId: mix, itemId: over, mode: 'additive' });

  // ---- nested scenes
  const outer = await sceneNamed('outer');
  const nested = await app.req('source.addExisting', { sceneId: outer, sourceId: main });
  await show(outer);
  const nest = await picture();
  check('a scene inside a scene, its group included', nest === 'kkrg', nest);
  check('a scene that another shows cannot be removed', /scene_in_use/.test(await errorOf('scene.remove', { sceneId: main })));
  check('a scene cannot contain itself through a group', (await errorOf('source.addExisting', { sceneId: main, sourceId: outer })) !== '' && nested.itemId > 0);

  // ---- cases from the independent review
  const review = await sceneNamed('review');
  await show(review);
  const a = await add(review, 'a', 'red');
  const pair = await app.req('source.group', { sceneId: review, itemIds: [{ itemId: a }], name: 'box' });
  await place(review, pair.itemId, 500, 300);
  await sleep(300);
  check('a second item of the same group is refused', /group_twice/.test(await errorOf('source.duplicate', { sceneId: review, itemId: pair.itemId, independent: false })));
  const only = async () => (await items(review)).find((i) => i.isGroup).children;
  const first = (await only())[0].itemId;
  await app.req('source.removeFromGroup', { sceneId: review, groupItemId: pair.itemId, itemId: first });
  await sleep(300);
  const b = await add(review, 'b', 'green');
  await place(review, b, 300, 200);
  await app.req('source.moveToGroup', { sceneId: review, groupItemId: pair.itemId, itemId: b });
  await sleep(300);
  const where = async () => {
    const g = await app.req('source.getTransform', { sceneId: review, itemId: pair.itemId });
    const kids = await Promise.all((await only()).map((c) => app.req('source.getTransform', { sceneId: pair.groupId, itemId: c.itemId })));
    return { kids, at: kids.map((k) => `${Math.round(g.x + k.x)},${Math.round(g.y + k.y)}`) };
  };
  let w = await where();
  check('into an empty group: the item stays where it was', w.at.join(' ') === '300,200', w.at.join(' '));
  check('an id inside a group is not used twice', (await only())[0].itemId !== first, `${first}`);
  const c = await add(review, 'c', 'blue');
  await place(review, c, -100, 50);
  await app.req('source.moveToGroup', { sceneId: review, groupItemId: pair.itemId, itemId: c });
  await sleep(300);
  w = await where();
  check('left of the group origin: both items stay where they were', [...w.at].sort().join(' ') === '-100,50 300,200', w.at.join(' '));
  const before_ = w.at.join(' ');
  await app.req('source.setTransform', { sceneId: pair.groupId, itemId: (await only())[0].itemId, x: 40, y: 0 });
  await sleep(300);
  const edited = (await where()).at.join(' ');
  const undo = await app.req('editor.undo');
  await sleep(300);
  const undone = (await where()).at.join(' ');
  await app.req('editor.redo');
  await sleep(300);
  check('an edit inside a group is undone and redone, the other item stays',
    undo.applied && edited !== before_ && undone === before_ && (await where()).at.join(' ') === edited, `${before_} | ${edited} | ${undone}`);
  await app.req('source.remove', { sceneId: review, itemId: pair.itemId });

  // ---- editing inside a group on the preview
  const input = (kind, x, y, extra = {}) => app.req('diag.previewInput', { kind, x, y, button: 0, ...extra });
  const key = (vk, extra = {}) => app.req('diag.previewInput', { key: vk, ...extra });
  const drag = async (from, to, extra = {}) => {
    await input('down', from[0], from[1], extra);
    await input('move', (from[0] + to[0]) / 2, (from[1] + to[1]) / 2, extra);
    await input('move', to[0], to[1], extra);
    await input('up', to[0], to[1], extra);
    await sleep(300);
  };
  const editor = async () => (await app.req('engine.getState')).editor;
  const undoStep = async () => { const r = await app.req('editor.undo'); await sleep(300); return r.applied; };
  const redoStep = async () => { const r = await app.req('editor.redo'); await sleep(300); return r.applied; };
  await app.req('editor.set', { mode: 'edit', snap: false });

  const hand = await sceneNamed('hand');
  await show(hand);
  const hr = await add(hand, 'h-red', 'red');
  const hg = await add(hand, 'h-green', 'green');
  await place(hand, hg, 960, 0);
  const box = await app.req('source.group', { sceneId: hand, itemIds: [{ itemId: hr }, { itemId: hg }], name: 'hbox' });
  await sleep(300);
  const kid = async (name) => (await items(hand)).find((i) => i.isGroup).children.find((c) => c.name === name).itemId;
  const onCanvas = async (name) => {
    const g = await app.req('source.getTransform', { sceneId: hand, itemId: box.itemId });
    const c = await app.req('source.getTransform', { sceneId: box.groupId, itemId: await kid(name) });
    return { x: Math.round(g.x + c.x * g.scaleX), y: Math.round(g.y + c.y * g.scaleY), w: Math.round(c.width * g.scaleX) };
  };
  await input('down', 1440, 270, { ctrl: true });
  await input('up', 1440, 270, { ctrl: true });
  let ed = await editor();
  check('Ctrl+click selects the item inside the group', ed.sceneId === box.groupId && ed.itemId === (await kid('h-green')), `${ed.sceneId} ${ed.itemId}`);
  await drag([1440, 270], [1440, 810]);
  const dragged = await picture();
  check('dragging moves only that item', dragged === 'rkkg', dragged);
  check('undo puts it back', (await undoStep()) && (await picture()) === 'rgkk');
  check('redo moves it again', (await redoStep()) && (await picture()) === 'rkkg');
  await undoStep();

  await drag([480, 270], [480, 810], { ctrl: true });
  const shifted = await picture();
  const stayed = await onCanvas('h-green');
  check('moving the top left item down: the group shifts, the other item stays', shifted === 'kgrk' && stayed.x === 960 && stayed.y === 0, `${shifted} ${stayed.x},${stayed.y}`);
  await undoStep();
  const home = [await onCanvas('h-red'), await onCanvas('h-green')];
  check('undo restores both canvas positions', home[0].x === 0 && home[0].y === 0 && home[1].x === 960 && home[1].y === 0 && (await picture()) === 'rgkk', JSON.stringify(home));

  await input('down', 1440, 270, { ctrl: true });
  await input('up', 1440, 270, { ctrl: true });
  await drag([1920, 540], [1440, 270]);
  const small = await onCanvas('h-green');
  check('resizing an item inside the group by its corner', Math.abs(small.w - 480) <= 2 && small.x === 960 && small.y === 0, JSON.stringify(small));
  await undoStep();
  check('undo of the resize', Math.abs((await onCanvas('h-green')).w - 960) <= 1);
  await key(39);
  await sleep(300);
  check('an arrow key moves the item inside the group', (await onCanvas('h-green')).x === 961);
  await key(27);
  ed = await editor();
  const up1 = ed.sceneId === hand && ed.itemId === box.itemId;
  await key(27);
  check('Esc goes back to the group, then to nothing', up1 && (await editor()).itemId === 0);
  await undoStep();

  // a group that is scaled and moved: the drag is measured on the canvas
  await app.req('source.setTransform', { sceneId: hand, itemId: box.itemId, x: 960, y: 540, scaleX: 0.5, scaleY: 0.5 });
  await sleep(300);
  await drag([1680, 675], [1200, 945], { ctrl: true });
  const scaled = await onCanvas('h-green');
  check('inside a scaled group the item follows the pointer', Math.abs(scaled.x - 960) <= 2 && Math.abs(scaled.y - 810) <= 2, JSON.stringify(scaled));
  await undoStep();
  await undoStep();
  check('and the group itself can be undone after it', (await picture()) === 'rgkk');
  const boxes = await app.req('diag.checkBoxes');
  check('boxes match libobs', boxes.maxError < 0.5, `${boxes.maxError}`);

  // ---- undo of group operations and blending
  const hist = await sceneNamed('history');
  await show(hist);
  const ur = await add(hist, 'u-red', 'red');
  const ug = await add(hist, 'u-green', 'green');
  await place(hist, ug, 960, 0);
  await place(hist, ur, 0, 540);
  const shape = async () => (await items(hist)).map((i) => (i.isGroup ? `[${i.children.map((c) => c.name).sort().join(',')}]` : i.name)).sort().join(' ');
  const made = await app.req('source.group', { sceneId: hist, itemIds: [{ itemId: ur }, { itemId: ug }], name: 'hgroup' });
  await sleep(300);
  check('grouping can be undone', (await editor()).canUndo && (await undoStep()) && (await shape()) === 'u-green u-red' && (await picture()) === 'kgrk', await shape());
  check('the move made before grouping can still be undone', (await undoStep()) && (await picture()) === 'rgkk');
  await redoStep();
  check('redo groups again, same ids', (await redoStep()) && (await shape()) === '[u-green,u-red]' && (await items(hist))[0].itemId === made.itemId && (await picture()) === 'kgrk', await shape());

  const ub = await add(hist, 'u-blue', 'blue');
  await place(hist, ub, 960, 540);
  await app.req('source.moveToGroup', { sceneId: hist, groupItemId: made.itemId, itemId: ub });
  await sleep(300);
  check('moving into a group: undo', (await undoStep()) && (await shape()) === '[u-green,u-red] u-blue' && (await picture()) === 'kgrb', await shape());
  check('moving into a group: redo', (await redoStep()) && (await shape()) === '[u-blue,u-green,u-red]' && (await picture()) === 'kgrb', await shape());
  const inner = (await items(hist))[0].children.find((c) => c.name === 'u-red');
  await app.req('source.removeFromGroup', { sceneId: hist, groupItemId: made.itemId, itemId: inner.itemId });
  await sleep(300);
  check('moving out of a group: undo', (await undoStep()) && (await shape()) === '[u-blue,u-green,u-red]' && (await picture()) === 'kgrb', await shape());
  await app.req('source.ungroup', { sceneId: hist, itemId: made.itemId });
  await sleep(300);
  check('ungrouping: undo brings the group back', (await undoStep()) && (await shape()) === '[u-blue,u-green,u-red]' && (await items(hist))[0].itemId === made.itemId && (await picture()) === 'kgrb', await shape());
  check('ungrouping: redo', (await redoStep()) && (await shape()) === 'u-blue u-green u-red' && (await picture()) === 'kgrb', await shape());
  await undoStep();

  // hidden items stay hidden when an undo moves them out of the group again
  const veil = await sceneNamed('veil');
  await show(veil);
  const va = await add(veil, 'v-red', 'red');
  const vb = await add(veil, 'v-green', 'green');
  await place(veil, vb, 960, 0);
  const vg = await app.req('source.group', { sceneId: veil, itemIds: [{ itemId: va }, { itemId: vb }], name: 'vgroup' });
  const hiddenKid = (await items(veil))[0].children.find((c) => c.name === 'v-red').itemId;
  await app.req('source.setVisible', { sceneId: vg.groupId, itemId: hiddenKid, visible: false });
  await sleep(300);
  await undoStep();
  const flatItems = await items(veil);
  check('undoing the grouping does not show a hidden item', flatItems.length === 2 && flatItems.find((i) => i.name === 'v-red').visible === false && (await picture()) === 'kgkk', JSON.stringify(flatItems.map((i) => [i.name, i.visible])));

  // the same group in a second scene keeps its picture through undo in the first
  const second = await sceneNamed('second');
  await app.req('source.copy', { sceneId: hist, itemId: made.itemId });
  await app.req('source.paste', { sceneId: second, independent: false });
  await show(second);
  const secondBefore = await picture();
  await show(hist);
  const lone = await add(hist, 'u-lone', 'red');
  await app.req('source.moveToGroup', { sceneId: hist, groupItemId: made.itemId, itemId: lone });
  await sleep(300);
  await undoStep();
  await show(second);
  const secondAfter = await picture();
  check('the other scene showing the group looks as before', secondAfter === secondBefore, `${secondBefore} -> ${secondAfter}`);
  await show(hist);
  check('an item added since is not lost by an older undo step', (await items(hist)).some((i) => i.name === 'u-lone'));

  const under = await sceneNamed('blendundo');
  await show(under);
  await add(under, 'bu-red', 'red');
  const top = await add(under, 'bu-green', 'green');
  await app.req('source.setBlend', { sceneId: under, itemId: top, mode: 'additive' });
  await sleep(300);
  check('blending: undo', (await undoStep()) && (await picture()) === 'gkkk');
  check('blending: redo', (await redoStep()) && (await picture()) === 'ykkk');
  await show(hist);
  await sleep(1000);
  const histBeforeRestart = await picture();

  // ---- restart
  await show(main);
  const beforeRestart = await picture();
  await sleep(1500);
  await app.quit();
  app = await launch(data, dev);
  list = await items(main);
  check('after restart: the group and its items', list.length === 1 && list[0].isGroup && list[0].children.length === 2, JSON.stringify(list.map((i) => [i.name, i.children?.length])));
  const restored = await picture();
  check('after restart: the same picture', restored === beforeRestart && restored === 'kkrg', `${beforeRestart} -> ${restored}`);
  await show(mix);
  const mixed = (await items(mix)).find((i) => i.name === 'over');
  const mixedPicture = await picture();
  check('after restart: blend settings', mixed.blendMode === 'additive' && mixed.blendMethod === 'srgb_off' && mixed.scaleFilter === 'lanczos' && mixedPicture === 'ykkk', `${mixed.blendMode} ${mixed.blendMethod} ${mixed.scaleFilter} ${mixedPicture}`);
  await show(flatScene);
  const flatAfter = await picture();
  check('after restart: copies and their filters', flatAfter === 'krkk', flatAfter);
  await show(hist);
  const histAfter = await picture();
  check('after restart: the scene edited by undo and redo', histAfter === histBeforeRestart, `${histBeforeRestart} -> ${histAfter}`);

  // ---- the panel shows the group
  await show(main);
  await sleep(800);
  const rows = await app.evaluate(`[...document.querySelectorAll('[data-testid=source-list] li')].map((e) => e.className.includes('source--child') ? '>' + e.querySelector('.source__name').textContent : e.querySelector('.source__name').textContent).join(' ')`);
  check('the source panel lists the group with its items under it', /^pair2 >\w+ >\w+$/.test(rows), rows);
  await app.quit();
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`GROUPS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
