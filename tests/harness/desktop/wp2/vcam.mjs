// Onframe virtual camera (WP2) without system registration: the output writes Program's size and frame rate to
// Onframe's own shared memory, stops, restarts, runs with recording, refuses a second copy and recovers after
// the program is killed; the filter DLL serves Onframe's class id and not OBS's.
// Not covered: registration and another program opening the camera (administrator rights).
// Usage: node vcam.mjs <new workdir>  Env: BS_PREVIEW, BS_OBS_SRC, BS_VCAM_BUILD, BS_VCVARS
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const build = `${work}/build`;
mkdirSync(build, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const source = fileURLToPath(new URL('./vcam_probe.c', import.meta.url));
const gen = `${process.env.BS_VCAM_BUILD}/gen`;
const obs = process.env.BS_OBS_SRC;
writeFileSync(`${build}/probe.cmd`, `@call "${process.env.BS_VCVARS}" >nul\r\n@cl /nologo /O2 /MD /I"${obs}/shared/obs-shared-memory-queue" /I"${obs}/shared/obs-tiny-nv12-scale" /I"${obs}/libobs" "${source}" "${gen}/shared-memory-queue.c" "${obs}/shared/obs-tiny-nv12-scale/tiny-nv12-scale.c" /Fe:probe.exe /link ole32.lib\r\n`);
const made = spawnSync('cmd', ['/c', '.\\probe.cmd'], { cwd: build });
if (made.status !== 0) throw new Error(`cl: ${made.stdout}${made.stderr}`);
const probe = (...args) => spawnSync(`${build}/probe.exe`, args, { encoding: 'utf8' }).stdout.trim();

const clsid = /DEFINE_GUID\(CLSID_OBS_VirtualVideo, ([^)]+)\)/.exec(readFileSync(`${gen}/virtualcam-guid.h`, 'utf8'))[1];
const hex = clsid.split(',').map((s) => s.trim().replace('0x', ''));
const guid = `{${hex[0]}-${hex[1]}-${hex[2]}-${hex[3]}${hex[4]}-${hex.slice(5).join('')}}`;
const dll = `${process.env.BS_PREVIEW}/runtime/data/onframe-virtualcam/onframe-virtualcam-module64.dll`.replaceAll('/', '\\');
check('the filter serves our class id', probe('filter', dll, guid) === 'object', guid);
check("and not OBS's", probe('filter', dll, '{A3FCE0F5-3493-419F-958A-ABA1250EC20B}') === 'no-class');

let app, second;
try {
  app = await launch(`${work}/data`);
  check('off at start', probe() === 'closed' && (await app.req('virtualcam.get')).active === false);
  const started = await app.req('virtualcam.start');
  await sleep(1000);
  // Whether Windows knows the camera is up to the user: the app must say what the registry says.
  const registered = spawnSync('reg', ['query', `HKCR\\CLSID\\${guid}\\InprocServer32`]).status === 0;
  check('starts and tells whether it is registered', started.active === true && started.registered === registered, JSON.stringify(started));
  const info = probe();
  check('writes Program size and frame rate', /^state=2 \d+x\d+ interval=\d+$/.test(info), info);
  await app.req('recording.start');
  await sleep(2000);
  check('runs together with recording', (await app.req('virtualcam.get')).active && /state=2/.test(probe()));
  await app.req('recording.stop');
  await sleep(1500);
  second = await launch(`${work}/data2`, { port: 9224 });
  const refused = await second.raw('virtualcam.start');
  check('a second copy is told the camera is in use', !refused.ok && refused.error.message === 'vcam_in_use|', JSON.stringify(refused.error));
  await second.quit();
  second = null;
  check('stops', (await app.req('virtualcam.stop')).active === false && probe() === 'closed', probe());
  check('and restarts', (await app.req('virtualcam.start')).active === true);
  await sleep(500);
  app.proc.kill(); // our own process: an abnormal end
  await sleep(1500);
  check('the shared memory is gone after an abnormal end', probe() === 'closed', probe());
  app = await launch(`${work}/data`);
  check('starts again afterwards', (await app.req('virtualcam.start')).active === true);

  // ---- a scene or a source instead of Program
  const scene = 'vcam-scene';
  await app.req('scene.create', { name: scene });
  const sceneId = (await app.req('scene.list')).scenes.find((s) => s.name === scene).id;
  const color = (await app.req('source.types')).types.find((t) => t.category === 'color').id;
  await app.req('source.create', { sceneId, type: color, name: 'vcam-color', settings: { color: 0xffffffff, width: 1920, height: 1080 } });
  const luma = () => Number(probe('pixel').split('=')[1]);
  const why = () => JSON.stringify(((r) => [r.status, r.stdout, r.stderr])(spawnSync(`${build}/probe.exe`, ['pixel'], { encoding: 'utf8' })));
  const listed = await app.req('virtualcam.get');
  check('scenes and picture sources can be chosen', listed.type === 'program' && listed.scenes.some((s) => s.name === scene) && listed.sources.some((s) => s.name === 'vcam-color'), JSON.stringify(listed));
  const onScene = await app.req('virtualcam.set', { type: 'scene', name: scene });
  await sleep(1000);
  check('switches to a scene while running', onScene.active === true && onScene.type === 'scene' && /state=2/.test(probe()), probe());
  // Program is another scene: only the chosen one is white
  check('the camera shows the chosen scene, not Program', luma() > 200, why());
  const onSource = await app.req('virtualcam.set', { type: 'source', name: 'vcam-color' });
  await sleep(500);
  check('and to one source', onSource.active === true && onSource.name === 'vcam-color' && /state=2/.test(probe()), probe());
  const missing = await app.raw('virtualcam.set', { type: 'source', name: 'no-such' });
  check('an unknown name is refused', !missing.ok && missing.error.message.startsWith('vcam_missing|'), JSON.stringify(missing.error));
  check('and the choice stays', (await app.req('virtualcam.get')).name === 'vcam-color');
  await app.req('virtualcam.stop');
  await app.quit();
  app = await launch(`${work}/data`);
  const kept = await app.req('virtualcam.get');
  check('the choice is kept over a restart', kept.type === 'source' && kept.name === 'vcam-color', JSON.stringify([kept.type, kept.name]));
  check('starts with it', (await app.req('virtualcam.start')).active === true);
  await sleep(500);
  const collection = await app.req('config.create', { kind: 'sceneCollection' });
  const profile = (await app.req('config.list')).activeProfileId;
  await app.req('config.update', { kind: 'profile', id: profile, data: { sceneCollectionId: collection.id } });
  await app.req('profile.apply', { id: profile });
  await sleep(2500);
  const after = await app.req('virtualcam.get');
  check('a changed scene collection leaves it running', after.active === true && app.exit === null, JSON.stringify([after.active, after.name, after.sources]));
  await sleep(500);
  check('a source that is gone gives a black picture', luma() < 40, why());
  check('back to Program while running', (await app.req('virtualcam.set', { type: 'program' })).active === true);

  // the screen: choosing a kind there takes its first entry
  await app.click('button', '파일');
  await sleep(300);
  await app.click('[role=menuitem]', '가상 카메라');
  await sleep(800);
  await app.evaluate(`(() => { const s = document.querySelector('[data-testid=vcam-type]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'scene'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await sleep(800);
  const chosen = await app.req('virtualcam.get');
  check('the screen chooses a scene', chosen.type === 'scene' && chosen.name !== '' && (await app.evaluate(`document.querySelector('[data-testid=vcam-name]')?.value`)) === chosen.name, JSON.stringify([chosen.type, chosen.name]));
  writeFileSync(`${work}/vcam-dialog.png`, Buffer.from(await app.shot(), 'base64'));
  await app.quit();
  check('closes normally while running', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  for (const a of [app, second]) if (a && a.exit === null) a.proc.kill();
  console.log(`VCAM passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
