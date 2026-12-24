// OBS frontend API compatibility (WP2), exercised from a Lua script: scene list and current scene, switching,
// recording control and state, events, and calls from the graphics thread (script timer).
// Usage: node frontend.mjs <new workdir>  Env: BS_PREVIEW
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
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
const out = `${work}/ran.txt`;
const lua = `${work}/frontend.lua`;
writeFileSync(lua, `obs = obslua
local function write(text)
  local f = io.open([[${out}]], "a")
  f:write(text .. "\\n")
  f:close()
end
local function current()
  local s = obs.obs_frontend_get_current_scene()
  if s == nil then return "-" end
  local n = obs.obs_source_get_name(s)
  obs.obs_source_release(s)
  return n
end
local last = ""
local function tick()
  local now = "tick recording=" .. tostring(obs.obs_frontend_recording_active()) .. " scene=" .. current()
  if now ~= last then last = now; write(now) end
end
local function on_event(e)
  if e == obs.OBS_FRONTEND_EVENT_SCENE_CHANGED then write("event scene " .. current())
  elseif e == obs.OBS_FRONTEND_EVENT_RECORDING_STARTED then write("event recording started")
  elseif e == obs.OBS_FRONTEND_EVENT_RECORDING_STOPPED then write("event recording stopped")
  elseif e == obs.OBS_FRONTEND_EVENT_VIRTUALCAM_STARTED then write("event camera started")
  elseif e == obs.OBS_FRONTEND_EVENT_VIRTUALCAM_STOPPED then write("event camera stopped")
  elseif e == obs.OBS_FRONTEND_EVENT_TRANSITION_DURATION_CHANGED then write("event duration " .. obs.obs_frontend_get_transition_duration())
  end
end
function script_properties()
  local p = obs.obs_properties_create()
  obs.obs_properties_add_button(p, "list", "list", function()
    local names = obs.obs_frontend_get_scene_names()
    write("scenes " .. table.concat(names, ",") .. " current " .. current())
    return false
  end)
  obs.obs_properties_add_button(p, "switch", "switch", function()
    local scenes = obs.obs_frontend_get_scenes()
    for _, s in ipairs(scenes) do
      if obs.obs_source_get_name(s) == "beta" then obs.obs_frontend_set_current_scene(s) end
    end
    obs.source_list_release(scenes)
    return false
  end)
  obs.obs_properties_add_button(p, "rec", "rec", function() obs.obs_frontend_recording_start(); return false end)
  obs.obs_properties_add_button(p, "stop", "stop", function() obs.obs_frontend_recording_stop(); return false end)
  obs.obs_properties_add_button(p, "camera", "camera", function() obs.obs_frontend_start_virtualcam(); return false end)
  obs.obs_properties_add_button(p, "cameraoff", "cameraoff", function() obs.obs_frontend_stop_virtualcam(); return false end)
  obs.obs_properties_add_button(p, "duration", "duration", function() obs.obs_frontend_set_transition_duration(900); return false end)
  obs.obs_properties_add_button(p, "shot", "shot", function() obs.obs_frontend_take_screenshot(); return false end)
  return p
end
function script_load(settings)
  obs.obs_frontend_add_event_callback(on_event)
  obs.timer_add(tick, 100)
  write("load")
end
`);
const ran = () => (existsSync(out) ? readFileSync(out, 'utf8') : '');

let app;
try {
  app = await launch(data);
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await app.req('scene.create', { name: 'alpha' });
  await app.req('scene.create', { name: 'beta' });
  const id = async (name) => (await app.req('scene.list')).scenes.find((s) => s.name === name).id;
  await app.req('scene.select', { sceneId: await id('alpha') });
  const script = (await app.req('script.add', { path: lua })).scripts[0];
  check('the script loads', script.loaded && /load/.test(ran()), script.log);
  const press = async (name) => (await app.req('script.pressButton', { id: script.id, name }), sleep(1500));
  await press('list');
  check('scene names and the current scene', /scenes .*alpha.*beta current alpha|scenes .*beta.*alpha.* current alpha/.test(ran()), ran());
  await press('switch');
  const state = await app.req('scene.list');
  check('a script switches the scene', state.currentSceneId === (await id('beta')));
  check('and is told so', /event scene beta/.test(ran()) && /tick recording=false scene=beta/.test(ran()), ran());
  await press('rec');
  await sleep(1500);
  check('a script starts recording', (await app.req('output.list')).recording.state === 'Streaming' && /event recording started/.test(ran()) && /tick recording=true/.test(ran()), ran());
  await press('stop');
  await sleep(2000);
  check('and stops it', (await app.req('output.list')).recording.state === 'Idle' && /event recording stopped/.test(ran()));
  await press('duration');
  check('a script changes the transition duration', (await app.req('transition.list')).durationMs === 900 && /event duration 900/.test(ran()), ran().slice(-200));
  await press('camera');
  const cameraOn = (await app.req('virtualcam.get')).active;
  await press('cameraoff');
  check('a script starts and stops the virtual camera', cameraOn && !(await app.req('virtualcam.get')).active && /event camera started/.test(ran()) && /event camera stopped/.test(ran()), ran().slice(-200));
  await press('shot');
  const pictures = () => (existsSync(`${data}/recordings`) ? readdirSync(`${data}/recordings`).filter((n) => n.endsWith('.png')) : []);
  check('a script saves a screenshot', pictures().length === 1, pictures().join());
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
  const log = readFileSync(`${data}/logs/desktop.log`, 'utf8');
  check('nothing calls the frontend without callbacks', !/with no callbacks/.test(log), (log.match(/.*with no callbacks.*/) ?? [''])[0]);
  check('no libobs allocation is left', /late bnum_allocs=0/.test(log), (log.match(/bnum_allocs=\d+/g) ?? []).join(' '));
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  if (!fail) rmSync(`${data}/recordings`, { recursive: true, force: true }); // test video this run made
  console.log(`FRONTEND passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
