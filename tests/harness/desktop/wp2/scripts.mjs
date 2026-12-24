// Lua scripts (WP2): a script chosen by the user runs, changes a source, shows its settings and buttons, is
// kept over a restart and can be removed. A script list never comes with a scene collection.
// Usage: node scripts.mjs <new workdir>  Env: BS_PREVIEW
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
// the settings folder and the script have names outside the ANSI code page (a Korean account name, an emoji)
const data = `${work}/설정 😀`;
mkdirSync(`${work}/스크립트`, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const out = `${work}/ran.txt`;
const lua = `${work}/스크립트/시험-😀.lua`;
writeFileSync(lua, `obs = obslua
local note = "start"
local function write(text)
  local f = io.open([[${out}]], "a")
  f:write(text .. "\\n")
  f:close()
end
function script_description() return "probe script" end
function script_properties()
  local p = obs.obs_properties_create()
  obs.obs_properties_add_text(p, "note", "Note", obs.OBS_TEXT_DEFAULT)
  obs.obs_properties_add_button(p, "mute", "Mute tone", function()
    local s = obs.obs_get_source_by_name("tone")
    if s ~= nil then
      obs.obs_source_set_muted(s, true)
      obs.obs_source_release(s)
      write("muted")
    end
    return true
  end)
  return p
end
function script_update(settings)
  note = obs.obs_data_get_string(settings, "note")
  write("update " .. note)
end
function script_load(settings) write("load") end
function script_unload() write("unload") end
`);
writeFileSync(`${work}/broken.lua`, 'this is not lua');
const ran = () => (existsSync(out) ? readFileSync(out, 'utf8') : '');

let app;
try {
  app = await launch(data);
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await app.req('scene.create', { name: 'lua' });
  const scene = (await app.req('scene.list')).scenes.find((s) => s.name === 'lua').id;
  await app.req('scene.select', { sceneId: scene });
  const media = (await app.req('source.types')).types.find((t) => t.category === 'media').id;
  await app.req('source.create', { sceneId: scene, type: media, name: 'tone', settings: {} });
  const sourceId = (await app.req('source.list', { sceneId: scene })).items[0].sourceId;
  const muted = async () => (await app.req('audio.list')).channels.find((c) => c.id === sourceId)?.muted;
  check('no script is listed at first', (await app.req('script.list')).scripts.length === 0);
  for (const [name, path] of [['a relative path', '시험-😀.lua'], ['another extension', out], ['a network path', '//server/share/a.lua'], ['a missing file', `${work}/none.lua`]]) {
    const r = await app.raw('script.add', { path });
    check(`refused: ${name}`, !r.ok && /script_path/.test(r.error.message), JSON.stringify(r.error));
  }
  const added = (await app.req('script.add', { path: lua })).scripts[0];
  check('the script is loaded and runs', added.loaded && added.description === 'probe script' && /load/.test(ran()), `${added.loaded} ${added.description}`);
  check('the same file twice is refused', !(await app.raw('script.add', { path: lua })).ok);
  let props = (await app.req('script.getProperties', { id: added.id })).properties;
  check('its settings are described', props.map((p) => `${p.name}:${p.type}`).join(' ') === 'note:text mute:button' && props[1].allowed, JSON.stringify(props.map((p) => p.name)));
  await app.req('script.setProperties', { id: added.id, settings: { note: 'hello' } });
  check('a changed setting reaches the script', /update hello/.test(ran()));
  await app.req('audio.setMuted', { id: sourceId, muted: false });
  await app.req('script.pressButton', { id: added.id, name: 'mute' });
  check('its button changes a source of this program', /muted/.test(ran()) && (await muted()) === true, `${await muted()}`);
  // Python: only an installation OBS can load is accepted
  const bad = await app.raw('script.setPython', { path: work });
  check('a folder that is not Python is refused', !bad.ok && /python_folder/.test(bad.error.message), JSON.stringify(bad.error));
  if (process.env.BS_PYTHON_NEW) {
    const newer = await app.raw('script.setPython', { path: process.env.BS_PYTHON_NEW });
    check('a Python newer than OBS supports is refused', !newer.ok && /python_version/.test(newer.error.message), JSON.stringify(newer.error));
  }
  // Python with the bundled runtime: no folder chosen
  await app.req('script.setPython', { path: '' });
  const py = `${work}/스크립트/probe.py`;
  writeFileSync(py, `import obspython as obs
import sys, os, json, ssl, sqlite3, ctypes

def write(text):
    with open(r"${out}", "a", encoding="utf-8") as f:
        f.write(text + "\\n")

def script_description():
    return "python probe"

def script_properties():
    p = obs.obs_properties_create()
    obs.obs_properties_add_button(p, "unmute", "Unmute tone", pressed)
    return p

def pressed(props, prop):
    s = obs.obs_get_source_by_name("tone")
    obs.obs_source_set_muted(s, False)
    obs.obs_source_release(s)
    write("py unmuted " + ",".join(sorted(obs.obs_frontend_get_scene_names())))
    return True

def script_load(settings):
    write("py load %d.%d prefix=%s" % (sys.version_info[0], sys.version_info[1], os.path.basename(sys.prefix)))
`);
  const withPy = await app.req('script.add', { path: py });
  const probe = withPy.scripts.find((s) => s.path === py);
  check('a Python script runs on the bundled Python', probe?.loaded && withPy.pythonBundled && withPy.pythonLoaded && /py load 3\.12 prefix=python-embed/.test(ran()), `${probe?.loaded} ${probe?.log.slice(0, 300)} ${ran().slice(-120)}`);
  if (probe?.loaded) {
    await app.req('audio.setMuted', { id: sourceId, muted: true });
    await app.req('script.pressButton', { id: probe.id, name: 'unmute' });
    await sleep(500);
    check('its button uses obspython and the frontend API', (await muted()) === false && /py unmuted .*lua/.test(ran()), ran().slice(-120));
  }
  if (probe) await app.req('script.remove', { id: probe.id });
  const broken = (await app.req('script.add', { path: `${work}/broken.lua` })).scripts[1];
  check('a broken script is reported, not loaded', !broken.loaded && broken.log.length > 0, broken.log.slice(0, 120));
  await app.req('script.remove', { id: broken.id });
  await app.quit();
  check('closes normally with a script', app.exit === 0 && /unload/.test(ran()), `${app.exit}`);

  writeFileSync(out, '');
  app = await launch(data);
  await sleep(1000);
  const after = (await app.req('script.list')).scripts;
  props = (await app.req('script.getProperties', { id: after[0].id })).properties;
  check('after restart: loaded again with its setting', after.length === 1 && after[0].loaded && /load/.test(ran()) && props[0].value === 'hello', `${after.length} ${props[0]?.value}`);
  await app.req('script.remove', { id: after[0].id });
  check('removed: unloaded and gone', /unload/.test(ran()) && (await app.req('script.list')).scripts.length === 0);
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`SCRIPTS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
