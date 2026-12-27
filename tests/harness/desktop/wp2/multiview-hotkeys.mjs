// Multiview layouts, clicks and resource use, and the shortcuts added in WP2 bundle 3 (pressed on our own preview
// window through the development hook, never on the real keyboard).
// Usage: node multiview-hotkeys.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN, BS_DEV_URL
import { mkdirSync } from 'node:fs';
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
const until = async (f, ms = 5000) => {
  for (let t = 0; t < ms; t += 100) {
    if (await f()) return true;
    await sleep(100);
  }
  return !!(await f());
};
spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=60:d=10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', `${media}/clip.mp4`]);

/** CPU % (of all cores), working set and private MB, GPU 3D % and dedicated GPU MB of one process, over `s` seconds. */
const usage = (pid, s = 15) => {
  const script = `$ErrorActionPreference='SilentlyContinue'; $a=(Get-Process -Id ${pid}).CPU; $t=Get-Date
$g=@(); $m=@(); for($i=0;$i -lt ${s};$i++){ $c=Get-Counter '\\GPU Engine(pid_${pid}_*engtype_3D)\\Utilization Percentage','\\GPU Process Memory(pid_${pid}_*)\\Dedicated Usage'
 $g+=($c.CounterSamples|?{$_.Path -like '*utilization*'}|Measure-Object CookedValue -Sum).Sum; $m+=($c.CounterSamples|?{$_.Path -like '*dedicated*'}|Measure-Object CookedValue -Sum).Sum; Start-Sleep -Milliseconds 100 }
$p=Get-Process -Id ${pid}; $cpu=($p.CPU-$a)/((Get-Date)-$t).TotalSeconds/[Environment]::ProcessorCount*100
@{cpu=[math]::Round($cpu,2); ws=[math]::Round($p.WorkingSet64/1MB); private=[math]::Round($p.PrivateMemorySize64/1MB); gpu=[math]::Round(($g|Measure-Object -Average).Average,2); vram=[math]::Round(($m|Measure-Object -Average).Average/1MB)}|ConvertTo-Json -Compress`;
  const p = spawnSync('pwsh', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 180000 });
  return JSON.parse(p.stdout.trim().split('\n').at(-1));
};

let app;
try {
  app = await launch(data, { args: ['--dev-template', '--dev-url', process.env.BS_DEV_URL] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await sleep(1500);
  const types = (await app.req('source.types')).types;
  const color = types.find((t) => t.category === 'color').id;
  const file = types.find((t) => t.category === 'media').id;
  const current = async () => (await app.req('scene.list')).currentSceneId;
  // 24 scenes; the first eight show a playing video
  const ids = [];
  let clip;
  for (let n = 0; n < 24; n++) {
    const id = (await app.req('scene.create', { name: `장면 ${n + 1}` })).sceneId;
    ids.push(id);
    if (n < 8) {
      if (!clip) clip = await app.req('source.create', { sceneId: id, type: file, name: '영상', settings: { is_local_file: true, local_file: `${media}/clip.mp4`, looping: true } });
      else await app.req('source.addExisting', { sceneId: id, sourceId: clip.sourceId });
    } else await app.req('source.create', { sceneId: id, type: color, name: `색 ${n + 1}`, settings: { color: 0xff000000 + ((n * 977 * 4099) % 0xffffff), width: 1920, height: 1080 } });
  }
  // the test scenes of the template go, so the grid starts with ours
  for (const s of (await app.req('scene.list')).scenes) if (!ids.includes(s.id)) await app.raw('scene.remove', { sceneId: s.id });
  await app.req('scene.select', { sceneId: ids[0] });
  await sleep(3000);

  const projector = () => win(app.proc.pid, 'list').filter((w) => w.class === 'BroadcastStudioProjector');
  const clickAt = (h, fx, fy, twice = false) => {
    const [cw, ch] = win(app.proc.pid, 'client', h);
    const x = Math.round(cw * fx);
    const y = Math.round(ch * fy);
    win(app.proc.pid, 'post', h, 0x201, 1, x, y);
    win(app.proc.pid, 'post', h, 0x202, 0, x, y);
    if (twice) win(app.proc.pid, 'post', h, 0x203, 1, x, y);
  };
  const before = usage(app.proc.pid);
  console.log(`INFO closed ${JSON.stringify(before)}`);
  // ---- layouts: the cell of scene 2, then of the last one, is picked by a click
  const layouts = [
    // side, cells, centre of cell 2 (fractions), the number and centre of the last cell
    ['top', 8, [0.375, 0.625], 8, [0.875, 0.875]],
    ['bottom', 8, [0.375, 0.125], 8, [0.875, 0.375]],
    ['left', 8, [0.875, 0.125], 8, [0.875, 0.875]],
    ['right', 8, [0.375, 0.125], 8, [0.375, 0.875]],
    ['top', 16, [0.375, 0.5625], 16, [0.875, 0.9375]],
    ['top', 24, [0.25, 0.5625], 24, [0.9167, 0.9375]],
    ['left', 24, [0.6875, 0.0833], 24, [0.9375, 0.9167]],
    ['top', 18, [0.25, 0.5833], 18, [0.9167, 0.9167]],
    ['right', 18, [0.25, 0.0833], 18, [0.4167, 0.9167]],
    ['scenesOnly', 4, [0.75, 0.25], 4, [0.75, 0.75]],
    ['scenesOnly', 9, [0.5, 0.1667], 9, [0.8333, 0.8333]],
    ['scenesOnly', 16, [0.375, 0.125], 16, [0.875, 0.875]],
    ['scenesOnly', 25, [0.3, 0.1], 24, [0.7, 0.9]],
  ];
  for (const [layout, scenes, second, last, lastAt] of layouts) {
    await app.req('projector.open', { type: 'multiview', layout, scenes, safeAreas: scenes === 8 });
    await sleep(1200);
    const h = projector()[0].hwnd;
    clickAt(h, ...second);
    const a = await until(async () => (await current()) === ids[1]);
    clickAt(h, ...lastAt);
    const b = await until(async () => (await current()) === ids[last - 1]);
    check(`${layout} ${scenes}: the cells are where they are drawn`, a && b, `${ids.indexOf(await current()) + 1}`);
    await sleep(600);
    win(app.proc.pid, 'shot', h, `${work}/multiview-${layout}-${scenes}.png`);
    await app.req('projector.close');
    await app.req('scene.select', { sceneId: ids[0] });
    await sleep(500);
  }
  // ---- studio mode: a click prepares, a double click sends it
  await app.req('studio.set', { enabled: true });
  await app.req('studio.setPreview', { sceneId: ids[2] });
  await app.req('transition.set', { type: 'fade_transition', durationMs: 3000 });
  await app.req('projector.open', { type: 'multiview' });
  await sleep(1200);
  let h = projector()[0].hwnd;
  clickAt(h, 0.375, 0.625);
  check('studio: a click prepares the scene, the program stays', (await until(async () => (await app.req('studio.get')).previewSceneId === ids[1])) && (await current()) === ids[0]);
  await sleep(600);
  win(app.proc.pid, 'shot', h, `${work}/multiview-studio.png`);
  clickAt(h, 0.375, 0.625, true);
  check('studio: a double click transitions to it', await until(async () => (await current()) === ids[1]));
  await sleep(1200);
  win(app.proc.pid, 'shot', h, `${work}/multiview-transition.png`);
  await sleep(2500);
  // ---- window size, full screen and resource use
  win(app.proc.pid, 'move', h, 100, 100, 640, 400);
  await sleep(800);
  win(app.proc.pid, 'shot', h, `${work}/multiview-small.png`);
  win(app.proc.pid, 'max', h);
  await sleep(800);
  check('the window resizes and maximises', projector()[0].max === true);
  await app.req('projector.close');
  const monitors = (await app.req('projector.list')).monitors;
  await app.req('projector.open', { type: 'multiview', monitor: 0 });
  await sleep(1500);
  const full = projector()[0];
  check('full screen covers the chosen monitor', full.rect[2] === monitors[0].width && full.rect[3] === monitors[0].height, JSON.stringify([full.rect, monitors]));
  win(app.proc.pid, 'shot', full.hwnd, `${work}/multiview-full.png`);
  if (monitors.length > 1) {
    await app.req('projector.close');
    await app.req('projector.open', { type: 'multiview', monitor: 1 });
    await sleep(1500);
    const second = projector()[0];
    check('and the second monitor', second.rect[2] === monitors[1].width && second.rect[3] === monitors[1].height && second.rect[0] !== full.rect[0], JSON.stringify(second.rect));
  }
  await app.req('projector.close');
  await app.req('studio.set', { enabled: false });
  await app.req('scene.select', { sceneId: ids[0] });
  await sleep(2000);
  const closed = usage(app.proc.pid);
  await app.req('projector.open', { type: 'multiview', scenes: 8 });
  await sleep(3000);
  const open8 = usage(app.proc.pid);
  await app.req('projector.close');
  await app.req('projector.open', { type: 'multiview', scenes: 24 });
  await sleep(3000);
  const open24 = usage(app.proc.pid);
  await app.req('projector.close');
  await sleep(3000);
  const after = usage(app.proc.pid);
  console.log(`INFO closed ${JSON.stringify(closed)}\nINFO multiview8 ${JSON.stringify(open8)}\nINFO multiview24 ${JSON.stringify(open24)}\nINFO closedAgain ${JSON.stringify(after)}`);
  check('nothing keeps rendering after it closes', after.gpu <= closed.gpu + 3 && after.cpu <= closed.cpu + 1.5, JSON.stringify([closed, after]));

  // ---- shortcuts
  const item = (await app.req('source.list', { sceneId: ids[9] })).items[0];
  const mic = (await app.req('audio.list')).channels[0];
  await app.req('transition.setQuick', { items: [{ type: 'cut_transition', durationMs: 300 }] });
  const key = (code, action, arg) => ({ action, ...(arg === undefined ? {} : { arg }), code, ctrl: false, alt: false, shift: false, global: false });
  const bound = await app.req('hotkey.set', { bindings: [
    key('F13', 'item.toggle', `${ids[9]}\n${item.itemId}`), key('F14', 'audio.unmute', mic.id), key('F15', 'audio.mute', mic.id),
    key('F16', 'media.stop', clip.sourceId), key('F17', 'source.hide', clip.sourceId), key('F18', 'source.show', clip.sourceId),
    key('F19', 'transition.quick', '1'), key('F20', 'scene.select', ids[5]),
  ] });
  check('the new shortcut actions are accepted', bound.bindings.length === 8);
  check('a plain letter is still refused', !(await app.raw('hotkey.set', { bindings: [key('KeyA', 'stream.stop')] })).ok);
  await app.req('hotkey.set', { bindings: bound.bindings });
  await app.req('editor.select', { sceneId: ids[0], itemId: 0 }).catch(() => undefined);
  const press = async (n) => {
    await app.req('diag.previewInput', { key: 0x7c + n - 13 });
    await sleep(700);
  };
  const visible = async (s) => (await app.req('source.list', { sceneId: s })).items[0].visible;
  const undoLabel = async () => (await app.req('editor.set', { mode: 'edit' })).undoLabel;
  const label = await undoLabel();
  await press(13);
  check('one item of another scene is hidden', (await visible(ids[9])) === false);
  await press(13);
  check('and shown again', (await visible(ids[9])) === true);
  await press(14);
  check('unmute', (await app.req('audio.list')).channels[0].muted === false);
  await press(15);
  check('mute', (await app.req('audio.list')).channels[0].muted === true);
  await press(17);
  check('hide a source', (await visible(ids[0])) === false);
  await press(18);
  check('show it', (await visible(ids[0])) === true);
  check('shortcuts leave the undo list alone', (await undoLabel()) === label, `${label} -> ${await undoLabel()}`);
  await press(16);
  check('media stop', ['stopped', 'ended'].includes((await app.req('source.media', { sourceId: clip.sourceId })).state));
  await press(20);
  check('a scene shortcut', (await current()) === ids[5]);
  await sleep(3500); // the scene shortcut used the 3 s fade chosen above
  await app.req('studio.set', { enabled: true });
  await app.req('studio.setPreview', { sceneId: ids[7] });
  await press(19);
  check('a quick transition', await until(async () => (await current()) === ids[7]));
  await app.req('studio.set', { enabled: false });
  await app.quit();
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) await app.quit();
  purgeKeys(data);
  console.log(`MULTIVIEW_HOTKEYS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
