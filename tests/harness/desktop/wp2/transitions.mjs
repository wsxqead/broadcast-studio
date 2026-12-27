// Transitions, the T-bar, studio duplication and the filter preview (WP2 bundle 2), checked on the pixels of
// the recording. Usage: node transitions.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN
import { mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys, win } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const m = `${work}/media`;
const data = `${work}/data`;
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
for (const [n, c] of [['red', 'red'], ['blue', 'blue']]) ffmpeg('-f', 'lavfi', '-i', `color=${c}:s=1920x1080`, '-frames:v', '1', `${m}/${n}.png`);
/** The colour in the middle of the picture at `at` seconds before the end of a recording: [r, g, b]. */
const middle = (file, at = 0.4) => {
  const raw = ffmpeg('-sseof', `-${at}`, '-i', file, '-frames:v', '1', '-vf', 'crop=200:200:860:440,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
  return [raw[0], raw[1], raw[2]];
};
const isRed = ([r, , b]) => r > 180 && b < 60;
const isBlue = ([r, , b]) => b > 180 && r < 60;
const isMix = ([r, , b]) => r > 60 && r < 200 && b > 60 && b < 200;

let app;
try {
  const args = { args: ['--dev-template'] };
  app = await launch(data, args);
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await sleep(1500);
  const state = async () => (await app.req('output.list')).recording.state;
  const record = async (during) => {
    const { path } = await app.req('recording.start');
    for (let i = 0; i < 40 && (await state()) !== 'Streaming'; i++) await sleep(100);
    await during();
    await app.req('recording.stop');
    for (let i = 0; i < 80 && (await state()) !== 'Idle'; i++) await sleep(100);
    await sleep(300);
    return path;
  };
  const picture = async (at) => middle(await record(() => sleep(900)), at);
  const image = (await app.req('source.types')).types.find((t) => t.category === 'image').id;
  const scene = async (name, file) => {
    const id = (await app.req('scene.create', { name })).sceneId;
    await app.req('source.create', { sceneId: id, type: image, name: `${name}-img`, settings: { file: `${m}/${file}.png` } });
    return id;
  };
  const red = await scene('빨강', 'red');
  const blue = await scene('파랑', 'blue');
  await app.req('transition.set', { type: 'cut_transition' });
  await app.req('scene.select', { sceneId: red });
  await sleep(800);
  check('the program starts red', isRed(await picture()));
  const info = () => app.req('transition.list');

  // ---- several transitions of one type
  const a = (await app.req('transition.add', { type: 'fade_to_color_transition', name: '흰 페이드' })).added;
  const b = (await app.req('transition.add', { type: 'fade_to_color_transition', name: '초록 페이드' })).added;
  check('two more transitions of one type', !!a && !!b && a !== b && (await info()).instances.length === 2, `${a} ${b}`);
  check('a second cut is refused', !(await app.raw('transition.add', { type: 'cut_transition', name: 'x' })).ok);
  const colorOf = async (key, argb) => {
    await app.req('transition.set', { type: key, durationMs: 3000 });
    await app.req('transition.setProperties', { settings: { color: argb, switch_point: 50 } });
  };
  await colorOf(a, 0xffffffff);
  await colorOf(b, 0xff00ff00);
  const colors = async () => {
    const out = [];
    for (const key of [a, b]) {
      await app.req('transition.set', { type: key });
      out.push((await app.req('transition.getProperties')).properties.find((p) => p.name === 'color').value);
    }
    return out;
  };
  const kept = await colors();
  check('each keeps its own settings', kept[0] === 0xffffffff && kept[1] === 0xff00ff00, JSON.stringify(kept));
  await app.req('transition.set', { type: b, durationMs: 3000 });
  const mid = await record(async () => {
    await sleep(500);
    await app.req('scene.select', { sceneId: blue });
    await sleep(1500); // half way: the colour
  });
  const half = middle(mid, 0.25);
  check('the chosen instance is what plays (green in the middle)', half[1] > 180 && half[0] < 90 && half[2] < 90, JSON.stringify(half));
  await sleep(2500);
  await app.req('transition.set', { type: 'cut_transition' });
  await app.req('scene.select', { sceneId: red });
  await sleep(500); // the cut ends on the next frames
  await app.req('scene.setTransition', { sceneId: blue, type: a, durationMs: 700 });
  await app.req('transition.rename', { id: a, name: '하얀 페이드' });
  check('renamed', (await info()).instances.find((x) => x.id === a)?.name === '하얀 페이드');
  await app.req('transition.setQuick', { items: [{ type: 'cut_transition', durationMs: 300 }, { type: a, durationMs: 500 }, { type: b, durationMs: 700 }] });
  check('the quick list is edited', (await info()).quick.length === 3);
  check('a quick entry of an unknown transition is refused', !(await app.raw('transition.setQuick', { items: [{ type: 'fade_transition#9', durationMs: 300 }] })).ok);
  await app.req('transition.remove', { id: a });
  const after = await info();
  const sceneBlue = (await app.req('scene.list')).scenes.find((s) => s.id === blue);
  check('removing one drops it from the scene and the quick list', after.instances.length === 1 && after.quick.length === 2 && !sceneBlue.transition, JSON.stringify([after.quick, sceneBlue.transition]));

  // ---- a source's own show / hide transition, on the recorded picture
  const at = { sceneId: red, itemId: (await app.req('source.list', { sceneId: red })).items[0].itemId };
  await app.req('source.setItemExtras', { ...at, showTransition: 'fade_transition', hideTransition: 'fade_transition', durationMs: 3000 });
  const during = async (visible) => {
    const file = await record(async () => {
      await sleep(600);
      await app.req('source.setVisible', { ...at, visible });
      await sleep(1400);
    });
    await sleep(2500);
    return middle(file, 0.25);
  };
  const hiding = await during(false);
  check('hiding fades out on the recording', hiding[0] > 40 && hiding[0] < 220, JSON.stringify(hiding));
  check('and ends hidden', (await picture())[0] < 20);
  const showing = await during(true);
  check('showing fades in', showing[0] > 40 && showing[0] < 220, JSON.stringify(showing));
  check('and ends shown', isRed(await picture()));
  // the other kinds cover or uncover only part of the picture half way
  const redShare = (file, at = 0.25) => {
    const raw = ffmpeg('-sseof', `-${at}`, '-i', file, '-frames:v', '1', '-vf', 'scale=96:54', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
    let n = 0;
    for (let i = 0; i < raw.length; i += 3) if (raw[i] > 120 && raw[i + 2] < 90) n++;
    return n / (raw.length / 3);
  };
  for (const kind of ['slide_transition', 'swipe_transition', 'wipe_transition']) {
    await app.req('source.setItemExtras', { ...at, showTransition: kind, hideTransition: kind, durationMs: 3000 });
    const part = async (visible) => {
      const file = await record(async () => {
        await sleep(600);
        await app.req('source.setVisible', { ...at, visible });
        await sleep(1400);
      });
      await sleep(2500);
      // wipe blends along its edge, so "partly red" also covers a soft middle value
      return { share: redShare(file), mid: middle(file, 0.25) };
    };
    const partly = (v) => (v.share > 0.03 && v.share < 0.97) || (v.mid[0] > 40 && v.mid[0] < 220);
    const out = await part(false);
    check(`${kind}: hiding is under way half way`, partly(out), JSON.stringify(out));
    check(`${kind}: ends hidden`, (await picture())[0] < 20);
    const back = await part(true);
    check(`${kind}: showing is under way half way`, partly(back), JSON.stringify(back));
    check(`${kind}: ends shown`, isRed(await picture()));
  }
  await app.req('source.setItemExtras', { ...at, showTransition: '', hideTransition: '' });

  // ---- T-bar
  await app.req('studio.set', { enabled: true, swap: true });
  await app.req('studio.setPreview', { sceneId: blue });
  await app.req('transition.set', { type: 'fade_transition', durationMs: 500 });
  const tbar = (value, release = false) => app.req('studio.tbar', { value, release });
  await tbar(0.5);
  await tbar(0.5, true); // let go in the middle: held
  await sleep(600);
  let studio = await app.req('studio.get');
  check('the bar holds in the middle', Math.abs(studio.tbar - 0.5) < 0.01, `${studio.tbar}`);
  const held = await picture();
  check('the recording shows the mix', isMix(held), JSON.stringify(held));
  check('the program named while held is the one it started from', studio.programSceneId === red && studio.previewSceneId === blue && (await app.req('scene.list')).currentSceneId === red, JSON.stringify(studio));
  const shown = await app.evaluate(`document.querySelector('[data-testid=studio-program-name]')?.textContent ?? ''`);
  check('and the label shows the way between the two', shown.includes('빨강') && shown.includes('파랑') && shown.includes('50%'), shown);
  // the program half of the window carries the same mix as the recording
  const mainWin = () => win(app.proc.pid, 'list').find((w) => w.children.length > 0);
  win(app.proc.pid, 'shot', mainWin().hwnd, `${work}/tbar-held.png`);
  await tbar(0.0, true);
  await sleep(500);
  check('taken back to the start', (await app.req('studio.get')).tbar === -1 && isRed(await picture()));
  check('the program scene is still red', (await app.req('scene.list')).currentSceneId === red);
  await tbar(0.6);
  await tbar(1.0, true);
  await sleep(900);
  studio = await app.req('studio.get');
  check('pushed to the end it finishes and Preview gets the old scene', studio.tbar === -1 && studio.programSceneId === blue && studio.previewSceneId === red, JSON.stringify(studio));
  check('the recording shows the new scene', isBlue(await picture()));
  await app.req('transition.set', { type: 'cut_transition' });
  await tbar(0.5);
  await sleep(400);
  const cutHeld = await picture();
  check('with a cut chosen the bar fades', isMix(cutHeld), JSON.stringify(cutHeld));
  await tbar(0.0, true);
  await sleep(500);
  check('a cut is still the chosen transition afterwards', (await info()).type === 'cut_transition');

  // ---- duplicated scenes: edits in Preview do not reach the program
  await app.req('studio.set', { duplicate: true, swap: false });
  await app.req('studio.setPreview', { sceneId: red });
  await app.req('studio.transition', {});
  await sleep(700);
  check('red is sent to the program', isRed(await picture()));
  const item = (await app.req('source.list', { sceneId: red })).items[0].itemId;
  await app.req('source.setVisible', { sceneId: red, itemId: item, visible: false });
  await sleep(500);
  check('hiding in Preview does not reach the program', isRed(await picture()));
  check('and nothing is marked live', (await app.req('studio.get')).live === false);
  await app.req('studio.transition', {});
  await sleep(700);
  const gone = await picture();
  check('the same scene can be sent again with its edits', !isRed(gone) && !isBlue(gone), JSON.stringify(gone));
  await app.req('source.setVisible', { sceneId: red, itemId: item, visible: true });
  await app.req('studio.set', { duplicate: false });
  await sleep(500);
  check('without duplication the program is the scene itself again', isRed(await picture()));

  // ---- vertical layout and the filter preview (window captures)
  const main = () => win(app.proc.pid, 'list').find((w) => w.children.length > 0);
  await app.req('studio.set', { vertical: true });
  await app.req('studio.setPreview', { sceneId: blue });
  await sleep(1000);
  check('vertical layout is on', (await app.req('studio.get')).vertical === true);
  win(app.proc.pid, 'shot', main().hwnd, `${work}/vertical.png`);
  await app.evaluate(`document.querySelector('[data-testid=studio-more]')?.click()`);
  await sleep(500);
  win(app.proc.pid, 'shot', main().hwnd, `${work}/studio-menu.png`);
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  // the filter preview in studio mode: the source beside Program
  await app.req('studio.setPreview', { sceneId: red });
  const studioSource = (await app.req('source.list', { sceneId: red })).items[0];
  await app.req('filter.preview', { sourceId: studioSource.sourceId, inset: 380 });
  await sleep(700);
  win(app.proc.pid, 'shot', main().hwnd, `${work}/filter-preview-studio.png`);
  await app.req('filter.preview', { sourceId: '' });
  await app.req('studio.set', { enabled: false });
  await app.req('scene.select', { sceneId: blue });
  await sleep(500);
  // the filters of the red picture, while blue is on the air
  await app.req('scene.select', { sceneId: red });
  await sleep(500);
  const redSource = (await app.req('source.list', { sceneId: red })).items[0];
  const on = await app.req('filter.preview', { sourceId: redSource.sourceId, inset: 380 });
  await sleep(700);
  check('the preview shows one source alone', on.active === true);
  win(app.proc.pid, 'shot', main().hwnd, `${work}/filter-preview-only.png`);
  check('and stops', (await app.req('filter.preview', { sourceId: '' })).active === false);
  await app.req('scene.select', { sceneId: blue });
  await sleep(500);
  check('a cut does not stay "transitioning" on screen', (await app.evaluate(`!document.querySelector('.transition-bar__state')`)) === true);
  await app.evaluate(`document.querySelector('[data-testid=transition-manage]').click()`);
  await sleep(500);
  check('the transition menu opens', (await app.evaluate(`[...document.querySelectorAll('[role=menuitem]')].filter((e) => e.textContent.includes('추가')).length`)) >= 4);
  win(app.proc.pid, 'shot', main().hwnd, `${work}/transition-menu.png`);
  await app.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
  await sleep(300);
  await app.evaluate(`document.querySelectorAll('[data-testid=source-list] > li')[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 420, clientY: 640 }))`);
  await sleep(300);
  await app.evaluate(`[...document.querySelectorAll('[role=menuitem]')].find((e) => /^필터(…|\.\.\.)?$/.test(e.textContent.trim()))?.click()`);
  await sleep(1200);
  check('opening the filters turns it on', (await app.evaluate(`!!document.querySelector('[data-testid=filter-preview]:checked')`)) === true);
  win(app.proc.pid, 'shot', main().hwnd, `${work}/filter-panel.png`);
  await app.evaluate(`[...document.querySelectorAll('[data-testid=filter-panel] button')].find((e) => e.textContent.trim() === '닫기')?.click()`);
  await sleep(500);
  win(app.proc.pid, 'shot', main().hwnd, `${work}/filter-closed.png`);

  // ---- kept after a restart
  await app.req('studio.set', { enabled: true, vertical: true, duplicate: true });
  await app.req('transition.set', { type: b });
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
  app = await launch(data, args);
  await sleep(1500);
  const again = await info();
  check('transitions and quick list are kept', again.type === b && again.instances.length === 1 && again.instances[0].name === '초록 페이드' && again.quick.length === 2, JSON.stringify([again.type, again.instances, again.quick]));
  const green = (await app.req('transition.getProperties')).properties.find((p) => p.name === 'color').value;
  check('with its settings', green === 0xff00ff00, `${green}`);
  studio = await app.req('studio.get');
  check('studio options are kept', studio.vertical === true && studio.duplicate === true, JSON.stringify(studio));
  await app.quit();
  check('closes normally again', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`TRANSITIONS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
