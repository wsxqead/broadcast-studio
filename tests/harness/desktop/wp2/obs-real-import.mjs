// WP2: the OBS import on files that OBS itself wrote. The OBS 33.0.3 build runs in portable mode with a seeded
// configuration, saves it again in its own format when it closes, and that folder is imported. No streaming,
// no network server; the installed OBS and its settings are not touched.
// Usage: node obs-real-import.mjs <new workdir>   Env: BS_PREVIEW, BS_OBS_BUILD
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { launch, sleep, purgeKeys, win } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
const obsDir = `${process.env.BS_OBS_BUILD}/rundir/RelWithDebInfo`;
const cfg = `${obsDir}/config/obs-studio`;
const NAME = 'bs-wp2';
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const key = (k, extra = {}) => ({ key: k, ...extra });
let obs;
let app;
let made = false;
try {
  if (existsSync(`${obsDir}/config`)) throw new Error(`${obsDir}/config already exists: not touching it`);
  made = true;
  const profile = `${cfg}/basic/profiles/${NAME}`;
  const collection = `${cfg}/basic/scenes/${NAME}.json`;
  mkdirSync(profile, { recursive: true });
  mkdirSync(`${cfg}/basic/scenes`, { recursive: true });
  writeFileSync(`${cfg}/global.ini`, '[General]\nFirstRun=true\nConfirmOnExit=false\nEnableAutoUpdates=false\n');
  writeFileSync(`${cfg}/user.ini`, `[General]\nFirstRun=true\nConfirmOnExit=false\n[Basic]\nProfile=${NAME}\nProfileDir=${NAME}\nSceneCollection=${NAME}\nSceneCollectionFile=${NAME}\n[BasicWindow]\nExtraBrowserDocks=[{"title":"Chat","url":"https://chat.example.invalid/","uuid":"11111111111111111111111111111111"}]\n`);
  writeFileSync(`${profile}/basic.ini`, `[General]\nName=${NAME}\n[Video]\nBaseCX=1280\nBaseCY=720\nOutputCX=1280\nOutputCY=720\nFPSType=0\nFPSCommon=30\n[Output]\nMode=Simple\n[Hotkeys]\nOBSBasic.StartRecording={"bindings":[{"key":"OBS_KEY_F6"}]}\n`);
  writeFileSync(collection, JSON.stringify({
    name: NAME, current_scene: 'Main', current_program_scene: 'Main', scene_order: [{ name: 'Main' }],
    sources: [
      { id: 'scene', versioned_id: 'scene', name: 'Main', hotkeys: { 'OBSBasic.SelectScene': [key('OBS_KEY_1', { control: true })], 'libobs.show_scene_item.1': [key('OBS_KEY_F7')], 'libobs.hide_scene_item.1': [key('OBS_KEY_F9')] },
        settings: { id_counter: 1, items: [{ id: 1, name: 'Color', visible: true, private_settings: { 'color-preset': 2 } }] } },
      { id: 'color_source', versioned_id: 'color_source_v3', name: 'Color', settings: { color: 4278190335, width: 320, height: 240 } },
    ],
  }));
  const seeded = readFileSync(collection, 'utf8');

  obs = spawn(`${obsDir}/bin/64bit/obs64.exe`, ['--portable', '--multi', '--disable-updater', '--disable-shutdown-check', '--profile', NAME, '--collection', NAME], { cwd: `${obsDir}/bin/64bit`, stdio: 'ignore' });
  let exited = null;
  obs.on('exit', (code) => (exited = code));
  let shown = false;
  for (let i = 0; i < 100 && !shown; i++) {
    await sleep(300);
    shown = win(obs.pid, 'list').some((w) => w.class.startsWith('Qt'));
  }
  check('OBS opens its window', shown);
  await sleep(6000);
  spawnSync('taskkill', ['/PID', String(obs.pid)]); // asks our own OBS to close, so that it saves
  for (let i = 0; i < 100 && exited === null; i++) await sleep(300);
  check('OBS closes and saves', exited === 0, `${exited}`);

  const saved = JSON.parse(readFileSync(collection, 'utf8'));
  const savedScene = saved.sources.find((s) => s.name === 'Main');
  check('the collection is in the format OBS writes', readFileSync(collection, 'utf8') !== seeded && !!savedScene?.uuid && !!savedScene?.settings.items[0].source_uuid, `${savedScene?.uuid}`);

  app = await launch(data);
  const chosen = { path: cfg.replaceAll('/', '\\'), profile: NAME, collection: `${NAME}.json` };
  const preview = await app.req('obs.preview', chosen);
  console.log(`INFO preview: ${JSON.stringify(preview.entries.filter((e) => e.status !== 'ok'))}`);
  const full = await app.req('obs.import', { ...chosen, hotkeys: true, docks: true });
  const bindings = (await app.req('hotkey.get')).bindings;
  const has = (action, code) => bindings.some((b) => b.action === action && b.code === code);
  check('the scene, show, hide and profile shortcuts arrive', has('scene.select', 'Digit1') && has('source.show', 'F7') && has('source.hide', 'F9') && has('record.start', 'F6'), JSON.stringify(bindings.map((b) => `${b.action}:${b.code}`)));
  check('the browser dock arrives', full.docksAdded === 1 && (await app.req('dock.list')).docks.some((d) => d.name === 'Chat'), JSON.stringify(full.docks));
  await app.req('profile.apply', { id: full.profileId });
  const current = (await app.req('scene.list')).currentSceneId;
  const items = (await app.req('source.list', { sceneId: current })).items;
  check('the item and its colour label arrive', items.length === 1 && items[0].color === 'red' && items[0].visible !== false, JSON.stringify(items));
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (obs && obs.exitCode === null) obs.kill(); // our own process
  if (app && app.exit === null) app.proc.kill();
  await sleep(1000);
  purgeKeys(data);
  if (made) rmSync(`${obsDir}/config`, { recursive: true, force: true }); // only what this test created
  console.log(`OBSREAL passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
