// Third-party OBS plugins (WP2): only a file the user added is loaded, after its hash still matches; its source
// works and survives a restart; a changed file, a non-plugin and a plugin that ends the program are handled.
// Usage: node plugins.mjs <new workdir>  Env: BS_PREVIEW, BS_OBS_SRC, BS_OBS_BUILD, BS_VCVARS
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, appendFileSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const build = `${work}/build`;
mkdirSync(build, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const source = fileURLToPath(new URL('./plugin_test.c', import.meta.url));
const obs = process.env.BS_OBS_SRC;
const out = process.env.BS_OBS_BUILD;
const compile = (name, defines = '') => {
  writeFileSync(`${build}/${name}.cmd`, `@call "${process.env.BS_VCVARS}" >nul\r\n@cl /nologo /LD /O2 /MD /std:c11 ${defines} /I"${obs}/libobs" /I"${out}/config" /I"${obs}/deps/w32-pthreads" "${source}" /Fe:${name}.dll /Fo:${name}.obj /link "${out}/libobs/RelWithDebInfo/obs.lib"\r\n`);
  const made = spawnSync('cmd', ['/c', `.\\${name}.cmd`], { cwd: build });
  if (made.status !== 0) throw new Error(`cl: ${made.stdout}${made.stderr}`);
  return `${build}/${name}.dll`;
};
const good = compile('bs-test-square');
const crash = compile('bs-test-crash', '/DCRASH_ON_LOAD');
writeFileSync(`${build}/not-a-plugin.dll`, 'text');

const data = `${work}/data`;
let app;
const list = async () => (await app.req('plugin.list')).plugins;
const types = async () => (await app.req('source.types')).types.map((t) => t.id);
const restart = async () => {
  await app.quit();
  app = await launch(data);
  await sleep(1000);
};
try {
  app = await launch(data);
  check('nothing is loaded at first', (await list()).length === 0 && !(await types()).includes('bs_test_square'));
  for (const [name, path] of [['a relative path', 'x.dll'], ['a network path', '//server/share/a.dll'], ['a file that is not a plugin', `${build}/not-a-plugin.dll`]]) {
    const r = await app.raw('plugin.add', { path });
    check(`refused: ${name}`, !r.ok && /plugin_(path|not)/.test(r.error.message), JSON.stringify(r.error));
  }
  const added = await app.req('plugin.add', { path: good });
  check('added, not loaded until the next start', added.restartNeeded && added.plugins[0].status === '' && !(await types()).includes('bs_test_square'));
  await restart();
  check('loaded at the next start', (await list())[0].status === 'loaded' && (await types()).includes('bs_test_square'), JSON.stringify(await list()));
  await app.req('scene.create', { name: 'p' });
  const scene = (await app.req('scene.list')).scenes.find((s) => s.name === 'p').id;
  await app.req('scene.select', { sceneId: scene });
  await app.req('source.create', { sceneId: scene, type: 'bs_test_square', name: 'square', settings: {} });
  const item = async () => (await app.req('source.list', { sceneId: scene })).items[0];
  await sleep(500);
  check('its source can be added and has its size', (await item())?.width === 640, `${(await item())?.width}`);
  await restart();
  check('and comes back after a restart', (await item())?.type === 'bs_test_square' && (await item()).width === 640);

  // the approved file is replaced
  await app.quit();
  copyFileSync(good, `${build}/kept.dll`);
  appendFileSync(good, 'changed');
  app = await launch(data);
  await sleep(1000);
  check('a changed file is not loaded', (await list())[0].status === 'changed' && !(await types()).includes('bs_test_square'), JSON.stringify(await list()));
  await app.req('plugin.remove', { id: (await list())[0].id });

  // a plugin that ends the program while loading is left out the next time
  await app.req('plugin.add', { path: crash });
  await app.quit();
  app = null;
  let crashed = false;
  try {
    const doomed = await launch(data);
    await sleep(3000);
    crashed = doomed.exit !== null && doomed.exit !== 0;
    if (doomed.exit === null) doomed.proc.kill();
  } catch {
    crashed = true;
  }
  check('the crashing plugin ends that start', crashed);
  app = await launch(data);
  await sleep(1000);
  check('the next start leaves it out and says so', (await list())[0].status === 'crashed', JSON.stringify(await list()));
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`PLUGINS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
