// Scene and group filters, deinterlacing of video-frame sources and the missing-file list, kept across a restart.
// Usage: node scene-filters.mjs <new workdir>  Env: BS_PREVIEW
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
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
  const items = async () => (await app.req('source.list', { sceneId: scene })).items;
  const names = async (id) => (await app.req('filter.list', { sourceId: id })).filters.map((f) => f.name);
  const types = (await app.req('filter.list', { sourceId: scene })).types;
  const video = types.find((t) => t.kind === 'video' && /color/i.test(t.id));
  check('a scene offers video filters only', !!video && types.every((t) => t.kind === 'video'), types.map((t) => t.id).join());
  await app.req('filter.add', { sourceId: scene, type: video.id, name: '장면 색' });
  const text = (await items()).find((i) => i.type.startsWith('text'));
  const image = (await items()).find((i) => i.type === 'image_source');
  await app.req('source.group', { sceneId: scene, name: '묶음', itemIds: [{ itemId: text.itemId }] });
  const group = (await items()).find((i) => i.isGroup);
  await app.req('filter.add', { sourceId: group.sourceId, type: video.id, name: '그룹 색' });
  check('scene and group keep their filters', (await names(scene)).join() === '장면 색' && (await names(group.sourceId)).join() === '그룹 색');
  const copy = (await app.req('scene.duplicate', { sceneId: scene, name: 'copy' })).sceneId;
  check('a duplicated scene has them too', (await names(copy)).join() === '장면 색');

  const still = await app.raw('source.setDeinterlace', { sourceId: image.sourceId, mode: 'yadif' });
  check('a still image cannot be deinterlaced', !still.ok && (await items()).find((i) => i.sourceId === image.sourceId).deinterlaceMode === undefined);
  const media = (await items()).find((i) => i.type === 'ffmpeg_source');
  await app.req('source.setDeinterlace', { sourceId: media.sourceId, mode: 'yadif', fieldOrder: 'bottom' });
  const set = (await items()).find((i) => i.sourceId === media.sourceId);
  check('a media source can', set.deinterlaceMode === 'yadif' && set.deinterlaceFieldOrder === 'bottom');
  check('an unknown mode is refused', !(await app.raw('source.setDeinterlace', { sourceId: media.sourceId, mode: 'best' })).ok);

  check('nothing is missing at first', (await app.req('source.missingFiles')).items.length === 0);
  const picture = `${work}/picture.png`;
  const original = (await app.req('source.getProperties', { sourceId: image.sourceId })).properties.find((p) => p.name === 'file').value;
  copyFileSync(original, picture);
  await app.req('source.setProperties', { sourceId: image.sourceId, settings: { file: picture } });
  await sleep(1500); // the image source closes the file once it has read it
  rmSync(picture); // the file this test made
  const gone = (await app.req('source.missingFiles')).items;
  check('a removed file is listed', gone.length === 1 && gone[0].sourceId === image.sourceId && gone[0].property === 'file' && gone[0].path === picture, JSON.stringify(gone));
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);

  app = await launch(data, { args: ['--dev-template'] });
  check('the filters are kept after a restart', (await names(scene)).join() === '장면 색' && (await names(group.sourceId)).join() === '그룹 색');
  check('the deinterlacing is kept', (await items()).find((i) => i.sourceId === media.sourceId)?.deinterlaceMode === 'yadif');
  await app.evaluate(`document.querySelector('.topbar__menus button').click()`);
  await sleep(400);
  const opened = await app.evaluate(`(() => { const b = [...document.querySelectorAll('[role=menuitem]')].find((e) => /누락 파일|Missing files/.test(e.textContent)); b?.click(); return !!b; })()`);
  await sleep(800);
  check('the file menu lists the missing picture', opened && (await app.evaluate(`document.querySelector('[data-testid=missing-files]')?.textContent ?? ''`)).includes('picture.png'));
  await app.quit();
  check('closes normally again', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`SCENEFILTERS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
