// WP2: named instances as a user makes them (create / copy / start), running and streaming side by side.
// Own data folder, local servers, fake keys. Usage: node instances.mjs <workdir>
// Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { launch, startServer, win, sleep, purgeKeys, EXE, PREVIEW } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const bytes = async (port) => {
  const r = await (await fetch(`http://127.0.0.1:${port}/v3/paths/list`)).json();
  return r.items.filter((p) => p.ready).reduce((n, p) => n + p.bytesReceived, 0);
};
const growing = async (port) => {
  const a = await bytes(port);
  await sleep(2500);
  return (await bytes(port)) > a;
};
const mutexExists = (name) =>
  spawnSync('py', ['-I', '-c', 'import ctypes,sys;sys.exit(0 if ctypes.windll.kernel32.OpenMutexW(0x100000,0,sys.argv[1]) else 1)', name]).status === 0;
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));
const win32 = (p) => p.replaceAll('/', '\\');

const servers = [startServer(0), startServer(1)];
const apps = [];
let childPid;
try {
  const a = await launch(data);
  apps.push(a);
  await a.req('scene.create', { name: 'from-default' });
  const hotkey = { action: 'record.split', code: 'F9', ctrl: true, alt: true, shift: true, global: true };
  await a.req('hotkey.set', { bindings: [hotkey] });
  await sleep(1500); // the settings are written

  // create
  check('a bad name is refused', !(await a.raw('instance.create', { name: '..\\x', copy: false })).ok);
  let list = (await a.req('instance.create', { name: '게임 B', copy: true })).instances;
  await a.req('instance.create', { name: 'empty', copy: false });
  check('the same name is refused (any case)', !(await a.raw('instance.create', { name: 'EMPTY', copy: false })).ok);
  list = (await a.req('instance.list')).instances;
  check('list has the default and the new instances', list.map((i) => i.name).join('|') === '|empty|게임 B', JSON.stringify(list));
  const bDir = `${data}/instances/게임 B/settings`;
  check('copy has scenes and presets but no key scope', existsSync(`${bDir}/scene-collections`) && !json(`${bDir}/app.json`).credentialScope);
  check('an empty instance starts with nothing', !existsSync(`${data}/instances/empty/settings/profiles`));

  // start B (through the test helper, which needs its own debug port)
  const b = await launch(data, { port: 9224, args: ['--instance', '게임 B'] });
  apps.push(b);
  const info = await b.req('app.getInfo');
  check('the second instance runs next to the first', a.exit === null && b.exit === null && info.instance === '게임 B', info.instance);
  check('both see each other', (await a.req('instance.list')).instances.find((i) => i.name === '게임 B').running && (await b.req('instance.list')).instances[0].running);
  const scenes = (await b.req('scene.list')).scenes.map((s) => s.name);
  check('the copy has the scenes of the default', scenes.includes('from-default'), scenes.join(','));
  check('its own key scope', json(`${bDir}/app.json`).credentialScope !== json(`${data}/settings/app.json`).credentialScope);
  check('the installer can see a named instance', mutexExists('Local\\BroadcastStudioDesktopDev-Running'));
  const hk = await b.req('hotkey.get');
  check('a global shortcut in use is reported', hk.results[0]?.status === 'taken', JSON.stringify(hk.results));
  await b.req('scene.create', { name: 'only-b' });
  check('a change in one instance stays there', !(await a.req('scene.list')).scenes.some((s) => s.name === 'only-b'));

  // same instance twice
  const dup = spawnSync(EXE, ['--data-dir', win32(data), '--instance', '게임 b'], { cwd: `${PREVIEW}/runtime/bin/64bit`, timeout: 6000 });
  check('the same instance does not start twice', dup.status === 2 || dup.error?.code === 'ETIMEDOUT', `status=${dup.status} ${dup.error?.code ?? ''}`);

  // both stream and record; keys are not copied, so B needs its own
  const outputs = async (app) => (await app.req('output.list'));
  const local = async (app, name) => (await outputs(app)).outputs.find((o) => o.name.startsWith(name));
  const aOut = await local(a, 'Local A');
  const bOut = await local(b, 'Local B');
  const cfg = await b.req('config.list');
  const preset = cfg.items.streamPreset.find((p) => p.name.startsWith('Local B'));
  check('the copy asks for its own stream key', !(await b.raw('output.start', { id: bOut.id })).ok);
  await b.req('secret.set', { presetId: preset.id, value: 'bs-ms-B2' });
  await sleep(500);
  const ra = (await a.req('recording.start')).path.replaceAll('\\', '/');
  const rb = (await b.req('recording.start')).path.replaceAll('\\', '/');
  await a.req('output.start', { id: aOut.id });
  await b.req('output.start', { id: bOut.id });
  await sleep(6000);
  check('both stream at once', (await growing(9997)) && (await growing(9987)));
  check('recordings are separated by folder and name', rb.includes('/recordings/게임 B/게임 B-rec-') && !ra.includes('게임'), `${ra} | ${rb}`);
  await b.req('recording.split').catch(() => undefined);

  const toDefault = await b.raw('instance.launch', { name: '' });
  check('the default instance can be asked for by its empty name', !toDefault.ok && /instance_running/.test(toDefault.error.message), JSON.stringify(toDefault.error));

  // closing B leaves A alone
  check('the second instance exits while live', (await b.quit()) === 0);
  check('the first keeps streaming', await growing(9997));
  check('the first keeps recording', (await outputs(a)).recording.state === 'Streaming');
  check('the installer mutex of named instances is gone', !mutexExists('Local\\BroadcastStudioDesktopDev-Running'));
  await a.req('output.stop', { id: aOut.id });
  await a.req('recording.stop');

  // start from the instance dialog command
  await a.req('instance.launch', { name: 'empty' });
  for (let i = 0; i < 40 && !childPid; i++) {
    await sleep(500);
    childPid = Number(/instance launched \(pid (\d+)\)/.exec(readFileSync(`${data}/logs/desktop.log`, 'utf8'))?.[1]) || 0;
  }
  let childWindow;
  for (let i = 0; i < 40 && !childWindow; i++) {
    await sleep(500);
    childWindow = win(childPid, 'list').find((w) => w.class === 'BroadcastStudioMainWindow');
  }
  check('started from the program, the instance opens its window', !!childWindow && (await a.req('instance.list')).instances.find((i) => i.name === 'empty').running);
  check('starting a running instance is refused', !(await a.raw('instance.launch', { name: 'empty' })).ok);
  await sleep(6000);
  spawnSync('py', ['-I', '-c', `import ctypes;ctypes.windll.user32.PostMessageW(${childWindow.hwnd},0x10,0,0)`]);
  let gone = false;
  for (let i = 0; i < 60 && !gone; i++) {
    await sleep(500);
    gone = !(await a.req('instance.list')).instances.find((x) => x.name === 'empty').running;
  }
  check('it closes on its own', gone);
  if (gone) childPid = 0;
  check('its log and web data are its own', existsSync(`${data}/instances/empty/logs/desktop.log`) && existsSync(`${data}/instances/empty/webview-data`));

  // rename and delete
  const refused = async (cmd, params, code) => {
    const r = await a.raw(cmd, params);
    return !r.ok && r.error.message.startsWith(`${code}|`);
  };
  check('the default instance cannot be renamed or deleted', !(await a.raw('instance.delete', { name: '' })).ok && !(await a.raw('instance.rename', { name: '', newName: 'z' })).ok);
  const b2 = await launch(data, { port: 9224, args: ['--instance', '게임 B'] });
  apps.push(b2);
  check('a running instance cannot be deleted', await refused('instance.delete', { name: '게임 B' }, 'instance_running'));
  check('nor renamed', await refused('instance.rename', { name: '게임 B', newName: 'x' }, 'instance_running'));
  await b2.quit();
  check('a name in use is refused', await refused('instance.rename', { name: '게임 B', newName: 'EMPTY' }, 'instance_exists'));
  check('a bad new name is refused', await refused('instance.rename', { name: '게임 B', newName: '../x' }, 'instance_name'));
  await sleep(2000); // the browser processes of the closed instance let go of its folder
  const scope = json(`${bDir}/app.json`).credentialScope;
  await a.req('instance.rename', { name: '게임 B', newName: '게임 C' });
  const cDir = `${data}/instances/게임 C`;
  check('renamed: the folder moved with its settings and key scope', !existsSync(`${data}/instances/게임 B`) && json(`${cDir}/settings/app.json`).credentialScope === scope);
  const c = await launch(data, { port: 9224, args: ['--instance', '게임 C'] });
  apps.push(c);
  const cOut = (await c.req('output.list')).outputs.find((o) => o.name.startsWith('Local B'));
  const started = await c.raw('output.start', { id: cOut.id });
  check('the renamed instance still has its stream key and scenes', started.ok && (await c.req('scene.list')).scenes.some((s) => s.name === 'only-b'), JSON.stringify(started.error));
  await c.req('output.stop', { id: cOut.id });
  await c.quit();
  check('its default recording folder follows the new name', !existsSync(`${data}/recordings/게임 B`) && existsSync(`${data}/recordings/게임 C`));
  const recordings = existsSync(`${data}/recordings/게임 C`) ? readdirSync(`${data}/recordings/게임 C`).length : 0;
  writeFileSync(`${data}/instances/empty/keep.mkv`, 'x');
  check('a folder holding a recording is not deleted', (await refused('instance.delete', { name: 'empty' }, 'instance_recordings')) && existsSync(`${data}/instances/empty/keep.mkv`));
  await sleep(2000);
  await a.req('instance.delete', { name: '게임 C' });
  check('deleted: its folder is gone', !existsSync(cDir) && !(await a.req('instance.list')).instances.some((i) => i.name === '게임 C'));
  check('its stored key is removed', /instance deleted \(folders to the Recycle Bin, 1 stored key/.test(readFileSync(`${data}/logs/desktop.log`, 'utf8')));
  check('its recordings and the default data stay', recordings > 0 && readdirSync(`${data}/recordings/게임 C`).length === recordings && existsSync(`${data}/settings/app.json`));
  const unknown = spawnSync(EXE, ['--data-dir', win32(data), '--instance', 'no such'], { cwd: `${PREVIEW}/runtime/bin/64bit`, timeout: 6000 });
  check('a name that does not exist does not create an instance', (unknown.status === 2 || unknown.error?.code === 'ETIMEDOUT') && !existsSync(`${data}/instances/no such`), `status=${unknown.status} ${unknown.error?.code ?? ''}`);

  // the UI
  await a.evaluate(`(() => { const b = [...document.querySelectorAll('.topbar__menus button')][0]; b.click(); })()`);
  await sleep(600);
  await a.click('[role=menuitem], .menu__item, button', '인스턴스');
  await sleep(1500);
  const rows = await a.evaluate(`[...document.querySelectorAll('[data-testid=instance-row]')].map((e) => e.textContent).join(' / ')`);
  check('the instance dialog lists them', rows.includes('empty') && rows.includes('기본 인스턴스'), rows);
  await a.click('[data-testid=instance-delete]', '삭제');
  await sleep(600);
  check('deleting asks first', await a.evaluate(`!!document.querySelector('[data-testid=instance-delete-ok]')`));
  const shot = await a.shot();
  writeFileSync(`${work}/dialog.png`, Buffer.from(shot, 'base64'));
  check('default instance exits', (await a.quit()) === 0);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  for (const app of apps) await app.quit();
  if (childPid) process.kill(childPid); // the instance this run started
  servers.forEach((s) => s.kill());
  for (const d of [data, `${data}/instances/게임 B`, `${data}/instances/게임 C`, `${data}/instances/empty`]) if (existsSync(`${d}/settings/app.json`)) purgeKeys(d);
}
console.log(`INSTANCES passed=${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
