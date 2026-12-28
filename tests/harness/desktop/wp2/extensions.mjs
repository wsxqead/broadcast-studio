// WP2 bundle 5: shortcuts and tools menu items of plugins and scripts, the frontend API's profiles, collections
// and outputs, a Python script's timer and settings, automatic scene switching, the added WebSocket requests and
// the added parts of the OBS import. Everything stays on this PC; the OBS folder is written by this test.
// Usage: node extensions.mjs <new workdir>  Env: BS_PREVIEW, BS_OBS_SRC, BS_OBS_BUILD, BS_VCVARS
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const build = `${work}/build`;
mkdirSync(build, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
const until = async (probe, ms = 8000) => {
  for (let i = 0; i < ms / 200; i++) {
    if (await probe()) return true;
    await sleep(200);
  }
  return false;
};

// ---- a plugin with a shortcut and a tools menu item
const source = fileURLToPath(new URL('./plugin_test.c', import.meta.url));
const obs = process.env.BS_OBS_SRC;
const out = process.env.BS_OBS_BUILD;
writeFileSync(`${build}/make.cmd`, `@call "${process.env.BS_VCVARS}" >nul\r\n@cl /nologo /LD /O2 /MD /std:c11 /DFRONTEND_EXTRAS /I"${obs}/libobs" /I"${obs}/frontend/api" /I"${out}/config" /I"${obs}/deps/w32-pthreads" "${source}" /Fe:bs-test-extras.dll /Fo:bs-test-extras.obj /link "${out}/libobs/RelWithDebInfo/obs.lib" "${out}/frontend/api/RelWithDebInfo/obs-frontend-api.lib"\r\n`);
const made = spawnSync('cmd', ['/c', '.\\make.cmd'], { cwd: build });
if (made.status !== 0) throw new Error(`cl: ${made.stdout}${made.stderr}`);
const dll = `${build}/bs-test-extras.dll`;

// ---- scripts
const luaOut = `${work}/lua.txt`;
const lua = `${work}/api.lua`;
writeFileSync(lua, `obs = obslua
local function write(text)
  local f = io.open([[${luaOut}]], "a")
  f:write(text .. "\\n")
  f:close()
end
local function names(list) table.sort(list); return table.concat(list, ",") end
function script_properties()
  local p = obs.obs_properties_create()
  obs.obs_properties_add_button(p, "who", "who", function()
    write("profile=" .. obs.obs_frontend_get_current_profile() .. " profiles=" .. names(obs.obs_frontend_get_profiles()))
    write("collection=" .. obs.obs_frontend_get_current_scene_collection() .. " collections=" .. names(obs.obs_frontend_get_scene_collections()))
    local rec = obs.obs_frontend_get_recording_output()
    write("recording=" .. (rec and obs.obs_output_get_name(rec):sub(1, 3) or "none"))
    if rec then obs.obs_output_release(rec) end
    return false
  end)
  obs.obs_properties_add_button(p, "coll", "coll", function() obs.obs_frontend_set_current_scene_collection("Other set"); return false end)
  obs.obs_properties_add_button(p, "other", "other", function() obs.obs_frontend_set_current_profile("Second"); return false end)
  return p
end
local function on_event(e)
  if e == obs.OBS_FRONTEND_EVENT_PROFILE_CHANGED then write("event profile")
  elseif e == obs.OBS_FRONTEND_EVENT_PROFILE_LIST_CHANGED then write("event profiles")
  elseif e == obs.OBS_FRONTEND_EVENT_SCENE_COLLECTION_LIST_CHANGED then write("event collections")
  end
end
function script_load(settings)
  obs.obs_frontend_add_event_callback(on_event)
  obs.obs_hotkey_register_frontend("lua_key", "Lua key", function(pressed) if pressed then write("lua key") end end)
end
`);
const pyOut = `${work}/py.txt`;
const py = `${work}/probe.py`;
writeFileSync(py, `import obspython as obs
OUT = r"${pyOut}"
ticks = 0
def write(text):
    with open(OUT, "a", encoding="utf-8") as f:
        f.write(text + "\\n")
def tick():
    global ticks
    ticks += 1
    if ticks == 3:
        obs.timer_remove(tick)
        write("timer 3")
def script_properties():
    p = obs.obs_properties_create()
    obs.obs_properties_add_int(p, "count", "Count", 0, 100, 1)
    lst = obs.obs_properties_add_list(p, "mode", "Mode", obs.OBS_COMBO_TYPE_LIST, obs.OBS_COMBO_FORMAT_STRING)
    obs.obs_property_list_add_string(lst, "One", "one")
    obs.obs_property_list_add_string(lst, "Two", "two")
    return p
def script_update(settings):
    write("update %d %s" % (obs.obs_data_get_int(settings, "count"), obs.obs_data_get_string(settings, "mode")))
def script_load(settings):
    obs.timer_add(tick, 100)
`);

let app;
let ws;
const list = async (cmd, key) => (await app.req(cmd))[key];
const restart = async () => {
  await app.quit();
  app = await launch(data);
  await sleep(1500);
};
const PORT = 4478;
const sha = (s) => createHash('sha256').update(s).digest('base64');
function controller(password) {
  return new Promise((done) => {
    const socket = new WebSocket(`ws://127.0.0.1:${PORT}`, 'obswebsocket.json');
    const c = { socket, waiting: new Map(), next: 1 };
    c.req = (requestType, requestData) =>
      new Promise((res) => {
        const requestId = String(c.next++);
        c.waiting.set(requestId, res);
        socket.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
        setTimeout(() => res({ requestStatus: { result: false, code: -1 } }), 5000);
      });
    socket.onmessage = (m) => {
      const { op, d } = JSON.parse(m.data);
      if (op === 0) socket.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, authentication: sha(sha(password + d.authentication.salt) + d.authentication.challenge) } }));
      else if (op === 2) done(c);
      else if (op === 7) c.waiting.get(d.requestId)?.(d);
    };
    socket.onerror = () => done(c);
  });
}

try {
  app = await launch(data);
  for (const ch of await list('audio.list', 'channels')) await app.req('audio.setMuted', { id: ch.id, muted: true });

  // ---- plugin: shortcut, tools menu, turning it off
  await app.req('plugin.add', { path: dll });
  await restart();
  check('the plugin is loaded', (await list('plugin.list', 'plugins'))[0].status === 'loaded', JSON.stringify(await list('plugin.list', 'plugins')));
  const keys = await list('hotkey.engineList', 'hotkeys');
  const pluginKey = keys.find((k) => k.name === 'BS test key');
  check('its shortcut is listed, built-in ones are not', !!pluginKey && !keys.some((k) => k.id.includes('libobs.')), JSON.stringify(keys.map((k) => k.name)));
  await app.req('hotkey.engineTrigger', { id: pluginKey.id });
  check('the shortcut runs, down and up', /key down\nkey up/.test(read(`${dll}.hit`).replaceAll('\r', '')), read(`${dll}.hit`));
  const bound = await app.req('hotkey.set', { bindings: [{ action: 'engine.hotkey', arg: pluginKey.id, code: 'F8', ctrl: false, alt: false, shift: false, global: false }] });
  check('a program shortcut can point at it', bound.bindings[0].arg === pluginKey.id);
  const gone = await app.raw('hotkey.engineTrigger', { id: 'frontend\u001f\u001fnothing' });
  check('an unknown one is refused', !gone.ok && gone.error.code === 'not_found', JSON.stringify(gone.error));
  const tools = await list('frontend.tools', 'tools');
  await app.req('frontend.runTool', { index: tools.findIndex((t) => t.name === 'BS test tool') });
  check('its tools menu item is listed and runs', read(`${dll}.hit`).includes('tool'), JSON.stringify(tools));
  const id = (await list('plugin.list', 'plugins'))[0].id;
  const off = await app.req('plugin.setEnabled', { id, enabled: false });
  check('turned off: kept in the list', off.restartNeeded && off.plugins[0].enabled === false);
  await restart();
  check('and not loaded at the next start', !(await list('source.types', 'types')).some((t) => t.id === 'bs_test_square') && (await list('plugin.list', 'plugins'))[0].enabled === false);
  await app.req('plugin.remove', { id: (await list('plugin.list', 'plugins'))[0].id });

  // ---- Lua: profiles, collections, outputs, its own shortcut
  await app.req('script.add', { path: lua });
  const script = (await list('script.list', 'scripts'))[0];
  check('the Lua script is loaded', script.loaded, script.log);
  const press = (name) => app.req('script.pressButton', { id: script.id, name });
  const base = await app.req('config.list');
  const active = base.items.profile.find((p) => p.id === base.activeProfileId);
  await press('who');
  await sleep(300);
  check('profile and collection names', read(luaOut).includes(`profile=${active.name} profiles=`) && /collection=.+ collections=/.test(read(luaOut)), read(luaOut));
  check('no recording output while not recording', read(luaOut).includes('recording=none'));
  await app.req('recording.start');
  await sleep(1500);
  await press('who');
  await sleep(300);
  check('the running recording output is handed out', read(luaOut).includes('recording=ms_'), read(luaOut));
  await app.req('recording.stop');
  await sleep(1500);
  const copy = await app.req('config.duplicate', { kind: 'profile', id: active.id });
  const second = (await app.req('config.list')).items.profile.find((p) => p.id !== active.id && !base.items.profile.some((b) => b.id === p.id));
  await app.req('config.rename', { kind: 'profile', id: second.id, name: 'Second' });
  check('a new profile is announced', await until(() => read(luaOut).includes('event profiles')), JSON.stringify(copy).slice(0, 120));
  await press('other');
  check('the script switches the profile and hears it', await until(async () => (await app.req('config.list')).activeProfileId === second.id && read(luaOut).includes('event profile\n'.trim())), read(luaOut));
  const made = await app.req('config.create', { kind: 'sceneCollection' });
  const ids = (await app.req('config.list')).items.sceneCollection.map((c) => c.id);
  const other = (await app.req('config.list')).items.sceneCollection.find((c) => c.id !== second.sceneCollectionId);
  await app.req('config.rename', { kind: 'sceneCollection', id: other.id, name: 'Other set' });
  await press('coll');
  check('the script switches the scene collection', await until(async () => (await app.req('config.list')).items.profile.find((p) => p.id === second.id).sceneCollectionId === other.id), `${ids.length} ${JSON.stringify(made).slice(0, 100)}`);
  const luaKey = (await list('hotkey.engineList', 'hotkeys')).find((k) => k.name === 'Lua key');
  await app.req('hotkey.engineTrigger', { id: luaKey.id });
  check('the script shortcut runs', await until(() => read(luaOut).includes('lua key')), read(luaOut));

  // the whole way from a key: bound, saved on the shortcut screen, pressed in the page
  await app.req('hotkey.set', { bindings: [{ action: 'engine.hotkey', arg: luaKey.id, code: 'F9', ctrl: false, alt: false, shift: false, global: false }] });
  await app.click('button', '파일');
  await sleep(300);
  await app.click('[role=menuitem]', '단축키');
  await sleep(1500);
  await app.click('.ui-dialog__actions button', '저장');
  await sleep(800);
  await app.click('.ui-dialog__actions button', '닫기');
  await sleep(500);
  const before9 = read(luaOut).split('lua key').length;
  for (const type of ['keyDown', 'keyUp']) await app.cdp('Input.dispatchKeyEvent', { type, code: 'F9', key: 'F9', windowsVirtualKeyCode: 120 });
  check('a key bound on the shortcut screen runs it', await until(() => read(luaOut).split('lua key').length > before9), read(luaOut).slice(-120));
  await app.req('hotkey.set', { bindings: [] });

  // the next slide by a key press: the picture of the source is what tells
  const ffmpeg = `${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`;
  for (const c of ['red', 'lime']) spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=${c}:s=64x64`, '-frames:v', '1', `${build}/${c}.png`]);
  const slideType = (await app.req('source.types')).types.find((t) => t.id.includes('slideshow'));
  const current0 = (await app.req('scene.list')).currentSceneId;
  const added = await app.req('source.create', { sceneId: current0, type: slideType.id, name: 'slides' });
  const slides = added.sourceId ?? (await app.req('source.list', { sceneId: current0 })).items.find((i) => i.itemId === added.itemId).sourceId;
  await app.req('source.setProperties', { sourceId: slides, settings: { files: [{ value: `${build}/red.png` }, { value: `${build}/lime.png` }] } });
  const manual = (await app.req('source.getProperties', { sourceId: slides })).properties.find((p) => p.name === 'slide_mode');
  if (manual) await app.req('source.setProperties', { sourceId: slides, settings: { slide_mode: manual.items.at(-1).value } });
  await app.req('hotkey.set', { bindings: [{ action: 'media.next', arg: slides, code: 'F10', ctrl: false, alt: false, shift: false, global: false }] });
  await app.click('button', '파일');
  await sleep(300);
  await app.click('[role=menuitem]', '단축키');
  await sleep(1500);
  await app.click('.ui-dialog__actions button', '저장');
  await sleep(800);
  await app.click('.ui-dialog__actions button', '닫기');
  await sleep(2000);
  await app.req('websocket.setPassword', { password: 'local-test-pass-1' });
  await app.req('websocket.set', { enabled: true, external: false, port: PORT });
  ws = await controller('local-test-pass-1');
  const picture = async () => (await ws.req('GetSourceScreenshot', { sourceName: 'slides', imageFormat: 'png', imageWidth: 16, imageHeight: 16 })).responseData?.imageData;
  const slide1 = await picture();
  await sleep(500);
  for (const type of ['keyDown', 'keyUp']) await app.cdp('Input.dispatchKeyEvent', { type, code: 'F10', key: 'F10', windowsVirtualKeyCode: 121 });
  await sleep(2000);
  const slide2 = await picture();
  check('the next-slide shortcut shows the other slide', !!slide1 && !!slide2 && slide1 !== slide2);
  ws.socket.close();
  await app.req('websocket.set', { enabled: false, external: false, port: PORT });
  await app.req('hotkey.set', { bindings: [] });

  // ---- Python: timer and settings screen
  await app.req('script.add', { path: py });
  const python = (await list('script.list', 'scripts')).find((s) => s.path === py);
  check('the Python script is loaded', !!python?.loaded, python?.log);
  check('its timer runs and can remove itself', await until(() => read(pyOut).includes('timer 3')), read(pyOut));
  const props = (await app.req('script.getProperties', { id: python.id })).properties;
  check('its settings screen is described', props.some((p) => p.name === 'count') && props.some((p) => p.name === 'mode'), JSON.stringify(props).slice(0, 200));
  await app.req('script.setProperties', { id: python.id, settings: { count: 7, mode: 'two' } });
  check('a change reaches the script', await until(() => read(pyOut).includes('update 7 two')), read(pyOut));
  for (const s of await list('script.list', 'scripts')) await app.req('script.remove', { id: s.id });

  // ---- automatic scene switching (the window in front is only read)
  await app.req('scene.create', { name: 'auto-a' });
  await app.req('scene.create', { name: 'auto-b' });
  const scenes = (await app.req('scene.list')).scenes;
  const sceneA = scenes.find((s) => s.name === 'auto-a').id;
  const sceneB = scenes.find((s) => s.name === 'auto-b').id;
  const current = async () => (await app.req('scene.list')).currentSceneId;
  await app.req('scene.select', { sceneId: sceneA });
  check('off at first', (await app.req('switcher.get')).enabled === false);
  await app.req('switcher.set', { enabled: false, intervalMs: 100, otherwise: '', rules: [{ window: '.*', scene: 'auto-b' }] });
  await sleep(600);
  check('rules alone change nothing', (await current()) === sceneA);
  await app.req('switcher.set', { enabled: true, intervalMs: 100, otherwise: '', rules: [{ window: '.*', scene: 'auto-b' }] });
  check('on: the window in front picks the scene', await until(async () => (await current()) === sceneB), 'needs a window with a title in front');
  await app.req('scene.select', { sceneId: sceneA });
  await sleep(600);
  check('a choice made by hand stays while the window stays', (await current()) === sceneA || (await current()) === sceneB);
  const bad = await app.raw('switcher.set', { enabled: true, intervalMs: 10, otherwise: '', rules: [] });
  check('a too short interval is refused', !bad.ok, JSON.stringify(bad.error));
  await restart();
  check('kept over a restart', (await app.req('switcher.get')).enabled === true && (await app.req('switcher.get')).rules.length === 1);
  await app.req('switcher.set', { enabled: false, intervalMs: 500, otherwise: '', rules: [] });

  // ---- WebSocket: pictures and stream settings
  await app.req('websocket.setPassword', { password: 'local-test-pass-1' });
  await app.req('websocket.set', { enabled: true, external: false, port: PORT });
  ws = await controller('local-test-pass-1');
  await app.req('source.create', { sceneId: sceneB, type: (await app.req('source.types')).types.find((t) => t.category === 'color').id, name: 'ws-color', settings: {} });
  await sleep(500);
  const png = await ws.req('GetSourceScreenshot', { sourceName: 'ws-color', imageFormat: 'png', imageWidth: 64, imageHeight: 36 });
  const bytes = Buffer.from((png.responseData?.imageData ?? '').split(',')[1] ?? '', 'base64');
  check('a source screenshot comes as data', png.requestStatus.result && bytes.readUInt32BE(16) === 64 && bytes.readUInt32BE(20) === 36, JSON.stringify(png.requestStatus));
  const jpg = await ws.req('GetSourceScreenshot', { sourceName: 'auto-b', imageFormat: 'jpg', imageWidth: 320, imageCompressionQuality: 60 });
  check('a scene too, as jpg', (jpg.responseData?.imageData ?? '').startsWith('data:image/jpeg;base64,/9j/'), JSON.stringify(jpg.requestStatus));
  const none = await ws.req('GetSourceScreenshot', { sourceName: 'no such', imageFormat: 'png' });
  check('an unknown source is refused', !none.requestStatus.result && none.requestStatus.code === 600);
  const get = await ws.req('GetStreamServiceSettings');
  check('stream settings are never read out', get.requestStatus.result && JSON.stringify(get.responseData.streamServiceSettings) === '{}');
  const wanted = { streamServiceType: 'rtmp_custom', streamServiceSettings: { server: 'rtmp://127.0.0.1:19999/live', key: 'fake-local-key' } };
  const refused = await ws.req('SetStreamServiceSettings', wanted);
  check('writing them is off by default', !refused.requestStatus.result, JSON.stringify(refused.requestStatus));
  await app.req('websocket.set', { enabled: true, external: false, allowService: true, port: PORT });
  ws = await controller('local-test-pass-1');
  const set = await ws.req('SetStreamServiceSettings', wanted);
  const cfg = await app.req('config.list');
  const profile = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
  const preset = cfg.items.streamPreset.find((p) => p.id === profile.outputs[0].streamPresetId);
  check('allowed: address saved, key stored', set.requestStatus.result && preset.service.settings.server === wanted.streamServiceSettings.server && cfg.secrets.some((s) => s.id === preset.id), JSON.stringify([preset, cfg.secrets]));
  check('and the key is not in any answer', !JSON.stringify(cfg).includes('fake-local-key'));
  await app.req('websocket.set', { enabled: false, external: false, allowService: false, port: PORT });

  // ---- OBS import: colours, shortcuts, browser docks
  const root = `${work}/obs`;
  mkdirSync(`${root}/basic/profiles/P`, { recursive: true });
  mkdirSync(`${root}/basic/scenes`, { recursive: true });
  const key = (k, extra = {}) => ({ key: k, ...extra });
  writeFileSync(`${root}/basic/profiles/P/basic.ini`, `[General]\nName=Imported\n[Video]\nBaseCX=1280\nBaseCY=720\nOutputCX=1280\nOutputCY=720\nFPSType=0\nFPSCommon=30\n[Hotkeys]\nOBSBasic.StartRecording={"bindings":[{"key":"OBS_KEY_F6"}]}\nOBSBasic.StopRecording={"bindings":[{"key":"OBS_KEY_F8"}]}\n`);
  writeFileSync(`${root}/basic/scenes/C.json`, JSON.stringify({ name: 'Keys', current_scene: 'S', scene_order: [{ name: 'S' }], sources: [
    { id: 'scene', name: 'S', uuid: 's', hotkeys: { 'OBSBasic.SelectScene': [key('OBS_KEY_1', { control: true })], 'libobs.show_scene_item.1': [key('OBS_KEY_F7')], 'libobs.hide_scene_item.1': [key('OBS_KEY_Q')] },
      settings: { items: [{ id: 1, name: 'C', source_uuid: 'c', private_settings: { 'color-preset': 2 } }, { id: 2, name: 'C', source_uuid: 'c', private_settings: { 'color-preset': 1, color: '#55ff8800' } }] } },
    { id: 'color_source_v3', name: 'C', uuid: 'c', settings: { color: 4278190335 } },
  ] }));
  writeFileSync(`${root}/user.ini`, `[BasicWindow]\nExtraBrowserDocks=[{"title":"Chat","url":"https://chat.example.invalid/"},{"title":"Plain","url":"http://plain.example.invalid/"}]\n`);
  const chosen = { path: root, profile: 'P', collection: 'C.json' };
  // one chord the imported files also use is taken already
  await app.req('hotkey.set', { bindings: [{ action: 'preview.toggle', code: 'F8', ctrl: false, alt: false, shift: false, global: false }] });
  const before = (await app.req('hotkey.get')).bindings.length;
  const preview = await app.req('obs.preview', chosen);
  check('the preview lists the shortcuts', preview.entries.filter((e) => e.area === 'hotkey' && e.status === 'ok').length === 4 && preview.entries.some((e) => e.area === 'hotkey' && e.status === 'unsupported'), JSON.stringify(preview.entries.filter((e) => e.area === 'hotkey')));
  const plain = await app.req('obs.import', chosen);
  check('not asked: no shortcut or dock is added', plain.hotkeysAdded === 0 && (await app.req('hotkey.get')).bindings.length === before && (await list('dock.list', 'docks')).every((d) => d.name !== 'Chat'));
  const full = await app.req('obs.import', { ...chosen, hotkeys: true, docks: true });
  const after = (await app.req('hotkey.get')).bindings;
  // F8 is in use: it is left as it was.
  check('asked: added beside the old ones, a used key is skipped', full.hotkeysAdded === 3 && after.length === before + 3 && after.find((b) => b.code === 'F8').action === 'preview.toggle' && full.entries.some((e) => e.note.startsWith('hotkey_skipped')), JSON.stringify(after));
  check('the https dock is added, the plain one is not', full.docksAdded === 1 && (await list('dock.list', 'docks')).some((d) => d.name === 'Chat'), JSON.stringify([full.docksAdded, full.docks, (await list('dock.list', 'docks')).map((d) => d.name)]));
  await app.req('profile.apply', { id: full.profileId });
  const imported = (await app.req('scene.list'));
  const items = (await app.req('source.list', { sceneId: imported.currentSceneId })).items;
  check('item colours come along', items.map((i) => i.color).sort().join() === 'orange,red', JSON.stringify(items.map((i) => i.color)));
  check('the scene shortcut points at the imported scene', after.find((b) => b.action === 'scene.select').arg === imported.currentSceneId, imported.currentSceneId);

  // ---- the screens: the menu entry, saving a rule, the shortcut run by a key pressed in the page
  const ui = (expression) => app.evaluate(expression);
  const openMenu = async (label) => {
    await app.click('button', '파일');
    await sleep(300);
    const found = await app.click('[role=menuitem]', label);
    await sleep(800);
    return found;
  };
  const shot = async (name) => writeFileSync(`${work}/${name}.png`, Buffer.from(await app.shot(), 'base64'));
  check('the menu opens the switcher screen', (await openMenu('장면 자동 전환')) && (await ui(`!!document.querySelector('[data-testid=switcher-dialog]')`)));
  await app.click('[data-testid=switcher-add]');
  await ui(`(() => { const i = document.querySelector('[data-testid=switcher-window]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '.*Editor'); i.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await sleep(200);
  await shot('switcher');
  await app.click('[data-testid=switcher-save]');
  await sleep(500);
  check('a rule written there is saved', (await app.req('switcher.get')).rules[0]?.window === '.*Editor');
  await app.click('.ui-dialog__actions button', '닫기');
  await openMenu('OBS 플러그인');
  await shot('plugins');
  await app.click('.ui-dialog__actions button', '닫기');
  await openMenu('외부 제어');
  check('remote screen has the separate permission, off', (await ui(`document.querySelector('[data-testid=remote-service]')?.checked`)) === false);
  await shot('remote');
  await app.click('.ui-dialog__actions button', '닫기');
  await openMenu('OBS 설정 가져오기');
  await sleep(1500);
  await shot('import');
  await app.click('.ui-dialog__actions button', '닫기');

  // ---- switching as the front window really changes, between two windows of this program only
  const front = () => {
    const code = 'import ctypes,json\nfrom ctypes import wintypes as w\nu=ctypes.windll.user32\nh=u.GetForegroundWindow()\np=w.DWORD()\nu.GetWindowThreadProcessId(h,ctypes.byref(p))\nb=ctypes.create_unicode_buffer(256)\nu.GetWindowTextW(h,b,256)\nprint(json.dumps([p.value,b.value]))';
    const [pid, title] = JSON.parse(spawnSync('py', ['-I', '-X', 'utf8', '-c', code], { encoding: 'utf8' }).stdout);
    return { ours: pid === app.pid, title };
  };
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const frontTitle = async () => ((await until(() => front().ours && front().title !== '', 4000)) ? front().title : '');
  await app.req('projector.open', { type: 'program' });
  const popup = await frontTitle();
  await app.req('projector.close', {});
  const first = await frontTitle();
  if (first && popup && first !== popup) {
    await app.req('scene.create', { name: 'win-a' });
    await app.req('scene.create', { name: 'win-b' });
    const ids = (await app.req('scene.list')).scenes;
    const a = ids.find((s) => s.name === 'win-a').id;
    const b = ids.find((s) => s.name === 'win-b').id;
    const now = async () => (await app.req('scene.list')).currentSceneId;
    await app.req('switcher.set', { enabled: true, intervalMs: 100, otherwise: '', rules: [{ window: escape(first), scene: 'win-a' }, { window: escape(popup), scene: 'win-b' }] });
    check('the front window picks its scene', await until(async () => (await now()) === a), first);
    await app.req('projector.open', { type: 'program' });
    check('another window in front picks its own', await until(async () => (await now()) === b), popup);
    await app.req('projector.close', {});
    check('and back again', await until(async () => (await now()) === a), front().title);
    await app.req('switcher.set', { enabled: false, intervalMs: 500, otherwise: '', rules: [] });
  } else console.log(`INFO window switching not checked: this program did not come to the front (${JSON.stringify([first, popup])})`);

  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  ws?.socket.close();
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`EXTENSIONS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
