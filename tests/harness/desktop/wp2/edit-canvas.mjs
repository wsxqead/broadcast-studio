// Placing items on the preview (WP2 bundle 2): snapping to other sources and edges, multi-selection with
// lock and groups, bounding boxes, safe areas / spacing, preview scaling and files dropped on the preview.
// Usage: node edit-canvas.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN, BS_DEV_URL (preview input is development mode only)
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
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
  const scene = (await app.req('scene.create', { name: '편집' })).sceneId;
  await app.req('scene.select', { sceneId: scene });
  await sleep(800);
  const color = (await app.req('source.types')).types.find((t) => t.category === 'color').id;
  const make = async (name, argb, x, y, w = 400, h = 300) => {
    const r = await app.req('source.create', { sceneId: scene, type: color, name, settings: { color: argb, width: w, height: h } });
    await app.req('source.setTransform', { sceneId: scene, itemId: r.itemId, x, y });
    return r;
  };
  const a = await make('A', 4278190335, 100, 100); // red
  const b = await make('B', 4278255360, 900, 500); // green
  const c = await make('C', 4294901760, 1400, 100, 200, 200); // blue
  const tf = (item, sceneId = scene) => app.req('source.getTransform', { sceneId, itemId: item.itemId });
  const place = (item, x, y) => app.req('source.setTransform', { sceneId: scene, itemId: item.itemId, x, y });
  const input = (kind, x, y, extra = {}) => app.req('diag.previewInput', { kind, x, y, button: 0, ...extra });
  const key = (vk, extra = {}) => app.req('diag.previewInput', { key: vk, ...extra });
  const drag = async (from, to, extra = {}) => {
    await input('down', from[0], from[1], extra);
    await input('move', (from[0] + to[0]) / 2, (from[1] + to[1]) / 2, extra);
    await input('move', to[0], to[1], extra);
    await input('up', to[0], to[1], extra);
    await sleep(250);
  };
  const click = async (x, y, extra = {}) => {
    await input('down', x, y, extra);
    await input('up', x, y, extra);
    await sleep(200);
  };
  const state = () => app.req('editor.set', { mode: 'edit' });
  const undo = () => app.req('editor.undo');
  const opts = async (o) => app.req('editor.set', o);
  await opts({ snap: true, snapScreen: true, snapCenter: true, snapSources: true, snapDistance: 10 });
  // Screen pixels per canvas pixel decide the reach: use offsets well inside and outside it.
  const boxes = await app.req('diag.checkBoxes');
  const view = Math.min(boxes.previewWidth / 1920, boxes.previewHeight / 1080);
  const reach = (10 * boxes.scale) / view;
  console.log(`INFO preview ${boxes.previewWidth}x${boxes.previewHeight}, reach ${reach.toFixed(1)} canvas px`);
  const off = Math.max(2, reach / 2);

  // ---- snapping
  await click(300, 250);
  await drag([300, 250], [300 + (500 - 100) - off, 250]); // A's right edge to just before B's left edge (900)
  check('a moved source snaps to another source', near((await tf(a)).x, 500), `${(await tf(a)).x}`);
  await place(a, 100, 100);
  await opts({ snapSources: false });
  await drag([300, 250], [300 + 400 - off, 250]);
  check('not when source snapping is off', near((await tf(a)).x, 500 - off, 2), `${(await tf(a)).x}`);
  await place(a, 100, 100);
  await opts({ snapSources: true });
  await drag([300, 250], [300 + 400 - off, 250], { ctrl: true });
  check('Ctrl holds snapping off', near((await tf(a)).x, 500 - off, 2), `${(await tf(a)).x}`);
  await place(a, 100, 100);
  await drag([300, 250], [300 + 400 - reach * 2.5, 250]);
  check('not beyond the snap distance', near((await tf(a)).x, 500 - reach * 2.5, 2), `${(await tf(a)).x}`);
  await opts({ snapDistance: 40 });
  await place(a, 100, 100);
  await drag([300, 250], [300 + 400 - reach * 2.5, 250]);
  check('a longer snap distance reaches it', near((await tf(a)).x, 500), `${(await tf(a)).x}`);
  await opts({ snapDistance: 10 });
  check('a distance out of range is refused', !(await app.raw('editor.set', { snapDistance: 0 })).ok);
  await place(a, 100, 100);
  await click(300, 250);
  await drag([500, 250], [900 - off, 250]); // the right edge handle of A towards B's left edge
  let t = await tf(a);
  check('a resized edge snaps too', near(t.x + t.width, 900), `${t.x + t.width}`);
  await app.req('source.setTransform', { sceneId: scene, itemId: a.itemId, x: 100, y: 100, scaleX: 1, scaleY: 1 });
  // a rotated item snaps by the box around it
  await app.req('source.setTransform', { sceneId: scene, itemId: a.itemId, rot: 90, x: 500, y: 100 }); // covers x 200..500
  await drag([350, 300], [350 - 200 + off, 300]);
  t = await tf(a);
  check('a rotated source snaps by its outline', near(t.x - 300, 0), `${t.x}`);
  await app.req('source.setTransform', { sceneId: scene, itemId: a.itemId, rot: 0, x: 100, y: 100 });

  // ---- multi-selection
  await click(300, 250);
  await click(1100, 650, { shift: true });
  let ed = await state();
  check('Shift+click selects a second item', ed.itemId === b.itemId && ed.also.length === 1 && ed.also[0].itemId === a.itemId, JSON.stringify([ed.itemId, ed.also]));
  await opts({ snap: false });
  await drag([1100, 650], [1150, 700]);
  let [ta, tb, tc] = [await tf(a), await tf(b), await tf(c)];
  check('both move together', near(ta.x, 150, 2) && near(ta.y, 150, 2) && near(tb.x, 950, 2) && near(tb.y, 550, 2) && near(tc.x, 1400), JSON.stringify([ta.x, ta.y, tb.x, tb.y, tc.x]));
  await undo();
  [ta, tb] = [await tf(a), await tf(b)];
  check('one undo puts both back', near(ta.x, 100) && near(tb.x, 900), JSON.stringify([ta.x, tb.x]));
  await key(39, { shift: true }); // right arrow
  [ta, tb] = [await tf(a), await tf(b)];
  check('arrows move both', near(ta.x, 110) && near(tb.x, 910), JSON.stringify([ta.x, tb.x]));
  await undo();
  await app.req('source.setLocked', { sceneId: scene, itemId: a.itemId, locked: true });
  await drag([1100, 650], [1150, 650]);
  [ta, tb] = [await tf(a), await tf(b)];
  check('a locked item of the selection stays', near(ta.x, 100) && near(tb.x, 950, 2), JSON.stringify([ta.x, tb.x]));
  await undo();
  await app.req('source.setLocked', { sceneId: scene, itemId: a.itemId, locked: false });
  await click(300, 250, { shift: true });
  ed = await state();
  check('Shift+click again takes one out', ed.also.length === 0 && ed.itemId === b.itemId, JSON.stringify([ed.itemId, ed.also]));
  await click(1500, 200);
  ed = await state();
  check('a plain click starts over', ed.itemId === c.itemId && ed.also.length === 0);
  // the list's Ctrl+click is the same selection
  const rows = await app.evaluate(`(() => { const r = [...document.querySelectorAll('[data-testid=source-list] > li')].find((e) => e.textContent.includes('A')); r.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true })); return !!r; })()`);
  await sleep(400);
  ed = await state();
  check('Ctrl+click in the list adds to it', rows && ed.itemId === c.itemId && ed.also.some((x) => x.itemId === a.itemId), JSON.stringify([ed.itemId, ed.also]));
  // group and another item move together
  await app.req('source.group', { sceneId: scene, name: '묶음', itemIds: [{ itemId: a.itemId }, { itemId: b.itemId }] });
  const group = (await app.req('source.list', { sceneId: scene })).items.find((i) => i.isGroup);
  await app.req('editor.select', { sceneId: scene, itemId: group.itemId, also: [{ itemId: c.itemId }] });
  const g0 = await tf(group);
  await drag([300, 250], [340, 280]);
  const g1 = await tf(group);
  tc = await tf(c);
  check('a group and an item move together', near(g1.x - g0.x, 40, 2) && near(tc.x, 1440, 2), JSON.stringify([g1.x - g0.x, tc.x]));
  await undo();
  check('and come back together', near((await tf(group)).x, g0.x) && near((await tf(c)).x, 1400));
  await app.req('source.ungroup', { sceneId: scene, itemId: group.itemId });
  const names = async () => (await app.req('source.list', { sceneId: scene })).items;
  const id = async (name) => ({ itemId: (await names()).find((i) => i.name === name).itemId });
  Object.assign(a, await id('A'));
  Object.assign(b, await id('B'));
  await opts({ snap: true });

  // ---- bounding box
  await app.req('source.setTransform', { sceneId: scene, itemId: c.itemId, boundsType: 2, boundsWidth: 500, boundsHeight: 250, boundsAlignment: 0 });
  t = await tf(c);
  check('a bounding box is set', t.boundsType === 2 && t.boundsWidth === 500 && t.boundsHeight === 250, JSON.stringify([t.boundsType, t.boundsWidth, t.boundsHeight]));
  await sleep(300);
  check('our box matches libobs with bounds', (await app.req('diag.checkBoxes')).maxError < 0.5);
  await app.req('source.setTransform', { sceneId: scene, itemId: c.itemId, boundsType: 3, cropToBounds: true });
  await sleep(300);
  t = await tf(c);
  check('outer fit with crop to box', t.boundsType === 3 && t.cropToBounds === true && (await app.req('diag.checkBoxes')).maxError < 0.5);
  await click(t.x + 250, t.y + 125);
  await drag([t.x + 500, t.y + 250], [t.x + 600, t.y + 300]);
  const t2 = await tf(c);
  check('dragging a corner resizes the box', t2.boundsWidth > 560 && t2.boundsHeight > 270 && near(t2.scaleX, t.scaleX), JSON.stringify([t2.boundsWidth, t2.boundsHeight]));
  await undo();
  check('undo restores the box', near((await tf(c)).boundsWidth, 500));
  check('unknown bounds values are refused', !(await app.raw('source.setTransform', { sceneId: scene, itemId: c.itemId, boundsType: 9 })).ok);
  await app.req('source.setTransform', { sceneId: scene, itemId: c.itemId, alignment: 0 });
  check('the item alignment point can be changed', (await tf(c)).alignment === 0);
  await app.req('source.setTransform', { sceneId: scene, itemId: c.itemId, alignment: 5 });
  // through the panel
  await app.req('editor.select', { sceneId: scene, itemId: c.itemId });
  await app.evaluate(`[...document.querySelectorAll('[data-testid=source-list] > li')].find((e) => e.textContent.includes('C')).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 300 }))`);
  await sleep(300);
  await app.evaluate(`[...document.querySelectorAll('[role=menuitem]')].find((e) => /변형 편집|Edit transform|변환/.test(e.textContent))?.click()`);
  await sleep(500);
  const panel = await app.evaluate(`(() => { const s = document.querySelector('[data-testid=transform-panel] select[data-field=boundsType]'); if (!s) return null;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '1'); s.dispatchEvent(new Event('change', { bubbles: true })); return s.options.length; })()`);
  await sleep(500);
  check('the transform panel edits the box', panel === 7 && (await tf(c)).boundsType === 1, `${panel}`);
  const main = () => win(app.proc.pid, 'list').find((w) => w.children.length > 0);
  if (main()) win(app.proc.pid, 'shot', main().hwnd, `${work}/bounds-panel.png`);
  await app.evaluate(`[...document.querySelectorAll('[data-testid=transform-panel] button')].find((e) => /닫기|Close/.test(e.textContent))?.click()`);
  await sleep(300);

  // ---- guides (drawn in the preview only)
  await opts({ safeAreas: true, spacing: true });
  await app.req('editor.select', { sceneId: scene, itemId: b.itemId });
  await sleep(800);
  if (main()) win(app.proc.pid, 'shot', main().hwnd, `${work}/guides.png`);
  ed = await state();
  check('safe areas and spacing are on', ed.safeAreas === true && ed.spacing === true);
  await app.evaluate(`[...document.querySelectorAll('.editor-tools button')].find((e) => /안내선|Guides/.test(e.textContent))?.click()`);
  await sleep(400);
  const menu = await app.evaluate(`[...document.querySelectorAll('[role=menuitemradio]')].map((e) => e.textContent + (e.getAttribute('aria-checked') === 'true' ? '*' : '')).join('|')`);
  check('the guides menu shows the options', /안전 영역 표시\*/.test(menu) && /스냅 거리 10\*/.test(menu) && /캔버스 크기/.test(menu), menu);
  if (main()) win(app.proc.pid, 'shot', main().hwnd, `${work}/guides-menu.png`);
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await sleep(300);

  // ---- preview scaling
  let z = await app.req('preview.zoom', { mode: 'canvas' });
  check('canvas size mode', z.mode === 'canvas', JSON.stringify(z));
  await sleep(500);
  await opts({ snap: false, safeAreas: false, spacing: false });
  await app.req('editor.select', { sceneId: scene, itemId: b.itemId });
  const before = await tf(b);
  await drag([before.x + 200, before.y + 150], [before.x + 260, before.y + 150]);
  check('dragging is exact at 1:1', near((await tf(b)).x, before.x + 60, 1.5), `${(await tf(b)).x}`);
  await undo();
  if (main()) win(app.proc.pid, 'shot', main().hwnd, `${work}/canvas-size.png`);
  z = await app.req('preview.zoom', { mode: 'output' });
  check('output size mode', z.mode === 'output');
  z = await app.req('preview.zoom', { mode: 'window' });
  check('back to fit', z.mode === 'window' && z.zoom === 1);
  check('an unknown mode is refused', !(await app.raw('preview.zoom', { mode: 'huge' })).ok);
  await opts({ snap: true, safeAreas: true });

  // ---- a file dropped on the native preview window (the Windows drop message)
  const png = `${work}/on-preview.png`;
  spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=64x36', '-frames:v', '1', png]);
  writeFileSync(`${work}/drop.py`, `
import ctypes, sys
from ctypes import wintypes as W
u, k = ctypes.WinDLL('user32'), ctypes.WinDLL('kernel32')
pid, path = int(sys.argv[1]), sys.argv[2].replace('/', chr(92))
found = []
PROC = ctypes.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
def child(h, _):
    name = ctypes.create_unicode_buffer(80); u.GetClassNameW(h, name, 80)
    if 'review' in name.value: found.append(h)
    return True
def top(h, _):
    p = W.DWORD(); u.GetWindowThreadProcessId(h, ctypes.byref(p))
    if p.value == pid: u.EnumChildWindows(h, PROC(child), 0)
    return True
u.EnumWindows(PROC(top), 0)
data = (path + chr(0) + chr(0)).encode('utf-16le')
head = (20).to_bytes(4, 'little') + bytes(12) + (1).to_bytes(4, 'little')
k.GlobalAlloc.restype = ctypes.c_void_p; k.GlobalLock.restype = ctypes.c_void_p
k.GlobalLock.argtypes = k.GlobalUnlock.argtypes = [ctypes.c_void_p]
h = k.GlobalAlloc(0x0042, len(head) + len(data))
p = k.GlobalLock(h); ctypes.memmove(p, head + data, len(head) + len(data)); k.GlobalUnlock(h)
u.PostMessageW.argtypes = [W.HWND, W.UINT, ctypes.c_void_p, W.LPARAM]
print(len(found), bool(found and u.PostMessageW(found[0], 0x0233, h, 0)))
`);
  const posted = spawnSync('py', ['-I', `${work}/drop.py`, String(app.proc.pid), png], { encoding: 'utf8' });
  await sleep(1500);
  check('a file dropped on the preview is added', (await names()).some((i) => i.name === 'on-preview' && i.type === 'image_source'), `${posted.stdout.trim()} ${posted.stderr}`);
  await undo();

  const kept = await tf(c);
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
  app = await launch(data, dev);
  await sleep(1500);
  const cNow = (await app.req('source.list', { sceneId: scene })).items.find((i) => i.name === 'C');
  const after = await app.req('source.getTransform', { sceneId: scene, itemId: cNow.itemId });
  check('the box is kept after a restart', after.boundsType === kept.boundsType && after.boundsWidth === kept.boundsWidth && after.cropToBounds === kept.cropToBounds, JSON.stringify([after.boundsType, after.boundsWidth]));
  ed = await app.req('editor.set', { mode: 'edit' });
  check('the guide options are kept', ed.safeAreas === true && ed.snapSources === true && ed.snapDistance === 10, JSON.stringify(ed));
  await app.quit();
  check('closes normally again', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`EDITCANVAS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
