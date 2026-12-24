// Show/hide transitions and color labels of items: applied, listed, copied with a scene, kept; drag reorders.
// Usage: node item-extras.mjs <new workdir>  Env: BS_PREVIEW
import { mkdirSync } from 'node:fs';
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

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await sleep(1500);
  const scene = (await app.req('scene.list')).currentSceneId;
  const items = async (s = scene) => (await app.req('source.list', { sceneId: s })).items;
  const text = (await items()).find((i) => i.type.startsWith('text'));
  const at = { sceneId: scene, itemId: text.itemId };
  const now = async (s = scene) => (await items(s)).find((i) => i.name === text.name);
  await app.req('source.setItemExtras', { ...at, showTransition: 'slide_transition', hideTransition: 'fade_transition', durationMs: 500, color: 'green' });
  let it = await now();
  check('show and hide transitions and the color are set', it.showTransition === 'slide_transition' && it.hideTransition === 'fade_transition' && it.transitionMs === 500 && it.color === 'green', JSON.stringify([it.showTransition, it.hideTransition, it.transitionMs, it.color]));
  check('unknown values are refused', !(await app.raw('source.setItemExtras', { ...at, showTransition: 'obs_stinger_transition' })).ok && !(await app.raw('source.setItemExtras', { ...at, color: 'pink' })).ok);
  for (let i = 0; i < 6; i++) {
    await app.req('source.setVisible', { ...at, visible: i % 2 === 1 });
    await sleep(150); // inside the transition
  }
  await sleep(800);
  check('quick hide and show with transitions is fine', (await now()).visible === true);
  // pasting a transform, or undoing a layout step, leaves the transitions and the color alone
  const other = (await items()).find((i) => i.type === 'image_source');
  await app.req('source.copy', { sceneId: scene, itemId: other.itemId });
  await app.req('source.pasteTransform', { sceneId: scene, itemId: text.itemId });
  it = await now();
  check('a pasted transform keeps them', it.showTransition === 'slide_transition' && it.color === 'green', JSON.stringify([it.showTransition, it.color]));

  const copy = (await app.req('scene.duplicate', { sceneId: scene, name: 'copy' })).sceneId;
  it = await now(copy);
  check('a duplicated scene has them', it.showTransition === 'slide_transition' && it.color === 'green');
  check('the list shows the color', await app.evaluate(`!!document.querySelector('[data-testid=color-dot]')`));

  const order = async () => (await items()).map((i) => i.name);
  const before = await order();
  await app.evaluate(`(() => { const rows = document.querySelectorAll('[data-testid=source-list] > li'); const d = new DataTransfer();
    rows[0].dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: d }));
    rows[2].dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: d }));
    rows[2].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: d })); })()`);
  await sleep(600);
  const after = await order();
  check('dragging a source moves it there', after[2] === before[0] && after[0] === before[1], `${before} -> ${after}`);
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);

  app = await launch(data, { args: ['--dev-template'] });
  it = await now();
  check('kept after a restart', it.showTransition === 'slide_transition' && it.hideTransition === 'fade_transition' && it.transitionMs === 500 && it.color === 'green');
  await app.req('source.setItemExtras', { sceneId: scene, itemId: it.itemId, showTransition: '', hideTransition: '', color: '' }); // ids are per run
  it = await now();
  check('and can be removed', it.showTransition === '' && it.hideTransition === '' && it.color === '', JSON.stringify([it.showTransition, it.hideTransition, it.color]));
  await app.quit();
  check('closes normally again', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`ITEMEXTRAS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
