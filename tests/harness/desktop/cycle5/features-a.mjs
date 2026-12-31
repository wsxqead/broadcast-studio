// Cycle 5, part A: switching and moving scene collections (SCN-07/08), lossless x264 and the file name pattern
// with OBS tokens and sub-folders (REC-04/12), when shortcuts work (HK-03), and OBS shortcuts of media sources,
// replay and studio mode (IMP-03, on a made-up OBS folder). Nothing is streamed.
// Usage: node features-a.mjs <new workdir>   Env: BS_PREVIEW, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { launch, sleep, purgeKeys, win } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const bundle = `${work}/collection.json`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const until = async (f, ms = 10000) => {
  for (let t = 0; t < ms; t += 250) {
    if (await f()) return true;
    await sleep(250);
  }
  return !!(await f());
};
const probe = (file, entries) => spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-show_entries', entries, '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout.trim();
const launchApp = () => launch(data, { args: ['--dev-template', '--dialog-file', bundle.replaceAll('/', '\\'), '--recordings', `${work}/rec`.replaceAll('/', '\\')] });
// A message to OUR window only, as Windows would deliver a registered shortcut; no keys are pressed.
const postHotkey = (hwnd, id) => spawnSync('pwsh', ['-NoProfile', '-Command', `Add-Type -Name P -Namespace W -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l); [DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p);'
  $p = 0; [void][W.P]::GetWindowThreadProcessId([W.P]::GetForegroundWindow(), [ref]$p)
  [void][W.P]::PostMessage([IntPtr]${hwnd}, 0x312, [IntPtr]${id}, [IntPtr]0); $p`], { encoding: 'utf8' }).stdout.trim();

let app;
try {
  app = await launchApp();
  const list = () => app.req('config.list');
  const active = async () => {
    const c = await list();
    return { c, profile: c.items.profile.find((p) => p.id === c.activeProfileId) };
  };

  // ---- SCN-07: collections switch without switching the profile
  const { c: first, profile } = await active();
  const original = profile.sceneCollectionId;
  const scenesBefore = (await app.req('scene.list')).scenes.map((s) => s.name);
  const made = await app.req('config.create', { kind: 'sceneCollection' });
  await app.req('config.update', { kind: 'profile', id: profile.id, data: { sceneCollectionId: made.id } });
  const scenesNew = (await app.req('scene.list')).scenes.map((s) => s.name);
  check('switching the collection shows its scenes', JSON.stringify(scenesNew) !== JSON.stringify(scenesBefore) && scenesNew.length === 1, `${scenesBefore} -> ${scenesNew}`);
  await app.req('scene.create', { name: '옮길 장면' });
  await app.req('source.create', { sceneId: (await app.req('scene.list')).currentSceneId, type: 'browser_source', name: 'widget', settings: { url: 'http://127.0.0.1:9/w?token=c5secret123456', webpage_control_level: 5 } });
  await app.req('config.update', { kind: 'profile', id: profile.id, data: { sceneCollectionId: original } });
  check('and switching back restores the first', JSON.stringify((await app.req('scene.list')).scenes.map((s) => s.name)) === JSON.stringify(scenesBefore));

  // ---- SCN-08: one collection to a file and back
  const out = await app.req('config.export', { collectionId: made.id });
  const text = readFileSync(bundle, 'utf8');
  const json = JSON.parse(text);
  check('a collection is written by itself', json.format === 'bs.collection-export' && json.items.sceneCollection.length === 1 && !json.items.profile, out.file);
  check('the widget token is not in the file', !text.includes('c5secret123456'));
  const back = await app.req('config.import', {});
  const after = await list();
  const imported = after.items.sceneCollection.find((s) => s.id === back.collectionId);
  check('it comes back as a new collection', !!imported && after.items.sceneCollection.length === first.items.sceneCollection.length + 2 && imported.scenes.some((s) => s.name === '옮길 장면'), imported?.name);
  check('an imported browser source gets no control of the program', imported.sources.find((s) => s.name === 'widget')?.settings.webpage_control_level <= 1);
  check('the current collection is unchanged by the import', (await active()).profile.sceneCollectionId === original);

  // ---- REC-04 / REC-12
  const { c, profile: now } = await active();
  const rec = c.items.recordingPreset.find((r) => r.id === now.recordingPresetId);
  const update = (data_) => app.raw('config.update', { kind: 'recordingPreset', id: rec.id, data: data_ });
  const bad = ['../out', 'a/../b', '/root', 'c:x', 'a\\b', 'con/x', 'a/b/c/d', 'x/', '%Q', 'a.b'];
  const answers = [];
  for (const p of bad) answers.push((await update({ fileNamePattern: p })).ok);
  check('patterns that could leave the folder or are unknown are refused', answers.every((a) => !a), bad.filter((_, i) => answers[i]).join(' '));
  const set = await update({ fileNamePattern: '%CCYY-%MM/%FPS fps/take-%hh%mm%ss', container: 'mkv', encoderMode: 'own', video: { encoder: 'x264', rateControl: 'lossless', width: 1280, height: 720 } });
  check('OBS tokens, sub-folders and lossless x264 are accepted', set.ok, JSON.stringify(set.error));
  await app.req('recording.start');
  await sleep(3000);
  await app.req('recording.stop');
  await sleep(2000);
  const items = (await app.req('recording.list')).items;
  const name = items[0]?.name ?? '';
  check('the file is made in the sub-folders and listed', /^\d{4}-\d{2}\/\d+ fps\/take-\d{6}\.mkv$/.test(name) && existsSync(`${work}/rec/${name}`), name);
  const profileName = name ? probe(`${work}/rec/${name}`, 'stream=profile') : '';
  check('x264 recorded without loss', profileName.includes('High 4:4:4 Predictive'), profileName);
  const refused = [];
  for (const n of ['../x.mkv', 'a/../../x.mkv', 'C:/x.mkv', 'a\\x.mkv', '/x.mkv']) refused.push((await app.raw('recording.remux', { name: n })).error?.code);
  check('a name outside the folder is refused', refused.every((r) => r === 'invalid_params'), refused.join(' '));
  const remux = await app.raw('recording.remux', { name });
  check('a file in a sub-folder can be remuxed', remux.ok && (await until(() => existsSync(`${work}/rec/${name.replace('.mkv', '.mp4')}`) && statSync(`${work}/rec/${name.replace('.mkv', '.mp4')}`).size > 1000, 20000)), JSON.stringify(remux.error));

  // ---- HK-03
  await app.req('hotkey.set', { bindings: [{ action: 'record.start', code: 'F9' }, { action: 'record.start', code: 'F10', global: true }] });
  await app.evaluate('location.reload()').catch(() => undefined);
  await sleep(4000);
  const recording = async () => (await app.req('output.list')).recording?.state === 'Streaming';
  const stop = async () => {
    if (await recording()) await app.req('recording.stop');
    await sleep(2500);
  };
  const pressLocal = async () => {
    for (const type of ['rawKeyDown', 'keyUp']) await app.cdp('Input.dispatchKeyEvent', { type, key: 'F9', code: 'F9', windowsVirtualKeyCode: 120 });
  };
  await app.req('settings.set', { hotkeyFocus: 'offInFocus' });
  check('the choice is stored', (await app.req('settings.get')).hotkeyFocus === 'offInFocus');
  await pressLocal();
  await sleep(2000);
  check('a key in the program does nothing when shortcuts are off with focus', !(await recording()));
  await app.req('settings.set', { hotkeyFocus: 'always' });
  await pressLocal();
  check('and works when always on', await until(recording));
  await stop();
  const hwnd = win(app.pid, 'list').find((w) => w.class === 'BroadcastStudioMainWindow').hwnd;
  for (const mode of ['offOutOfFocus', 'offInFocus']) {
    await app.req('settings.set', { hotkeyFocus: mode });
    const focused = postHotkey(hwnd, 2) === String(app.pid);
    const expected = mode === 'offOutOfFocus' ? focused : !focused;
    await sleep(2500);
    check(`global shortcut, ${mode}, program ${focused ? 'in' : 'out of'} focus: ${expected ? 'runs' : 'ignored'}`, (await recording()) === expected);
    await stop();
  }
  await app.req('settings.set', { hotkeyFocus: 'always' });
  await app.req('hotkey.set', { bindings: [] });

  // ---- IMP-03: a made-up OBS folder (only read)
  const obs = `${work}/obs-studio`;
  mkdirSync(`${obs}/basic/profiles/t`, { recursive: true });
  mkdirSync(`${obs}/basic/scenes`, { recursive: true });
  const key = (k, extra = {}) => ({ key: k, ...extra });
  writeFileSync(`${obs}/basic/profiles/t/basic.ini`, '[General]\nName=t\n[Video]\nBaseCX=1280\nBaseCY=720\nOutputCX=1280\nOutputCY=720\nFPSType=0\nFPSCommon=30\n[Output]\nMode=Simple\n[Hotkeys]\nOBSBasic.SaveReplayBuffer={"bindings":[{"key":"OBS_KEY_F5"}]}\nOBSBasic.EnablePreviewProgram={"bindings":[{"key":"OBS_KEY_F6"}]}\n');
  writeFileSync(`${obs}/basic/scenes/t.json`, JSON.stringify({
    name: 't', current_scene: 'Main', scene_order: [{ name: 'Main' }],
    sources: [
      { id: 'scene', versioned_id: 'scene', name: 'Main', settings: { id_counter: 1, items: [{ id: 1, name: 'Clip', visible: true }] } },
      { id: 'ffmpeg_source', versioned_id: 'ffmpeg_source', name: 'Clip', settings: { local_file: '' }, hotkeys: { 'MediaSource.Play': [key('OBS_KEY_F7')], 'MediaSource.Restart': [key('OBS_KEY_F8')], 'MediaSource.Stop': [key('OBS_KEY_F11')] } },
    ],
  }));
  await app.req('obs.import', { path: obs.replaceAll('/', '\\'), profile: 't', collection: 't.json', hotkeys: true });
  const bindings = (await app.req('hotkey.get')).bindings;
  const has = (action, code) => bindings.some((b) => b.action === action && b.code === code);
  check('media, replay-save and studio shortcuts of OBS arrive', has('media.playPause', 'F7') && has('media.restart', 'F8') && has('media.stop', 'F11') && has('replay.save', 'F5') && has('studio.toggle', 'F6'), JSON.stringify(bindings.map((b) => `${b.action}:${b.code}`)));

  check('closes normally', (await app.quit()) === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  purgeKeys(data);
  console.log(`CYCLE5_A passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
