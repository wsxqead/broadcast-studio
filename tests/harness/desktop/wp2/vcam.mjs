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
  check('starts (not registered on this PC)', started.active === true && started.registered === false, JSON.stringify(started));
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
  await app.quit();
  check('closes normally while running', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  for (const a of [app, second]) if (a && a.exit === null) a.proc.kill();
  console.log(`VCAM passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
