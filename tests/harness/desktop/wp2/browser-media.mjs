// Browser sources, media playback and capture device buttons (WP2 bundle 3): the window.obsstudio API and its
// events at each permission level, mouse / wheel / keyboard / form input in the interaction window, media
// controls and what a scene switch does to a playing file, plus streaming / replay buffer / virtual camera from
// the page (local MediaMTX). The page and its log are served by this script on 127.0.0.1. Input is sent as window messages to our own window only.
// Usage: node browser-media.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN, BS_MEDIAMTX_EXE
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys, startServer, win } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const media = `${work}/media`;
mkdirSync(media, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

const PAGE = `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:20px sans-serif;background:#222;color:#fff;width:800px;height:600px;overflow:hidden}
#b{position:absolute;left:50px;top:50px;width:200px;height:80px}form{position:absolute;left:50px;top:180px}input{width:300px;height:40px;font-size:20px}
#s{position:absolute;left:50px;top:280px;width:300px;height:200px;overflow:scroll;background:#444}#s div{height:2000px}</style>
<button id="b">누름</button><form id="f"><input id="i" autocomplete="off"></form><div id="s"><div>scroll</div></div><script>
const tag = new URLSearchParams(location.search).get('tag');
const log = (type, data) => fetch('/log', { method: 'POST', body: JSON.stringify({ tag, type, data: data === undefined ? null : data }) });
const o = window.obsstudio;
log('ready', { api: !!o, version: o && o.pluginVersion, host: !!(window.chrome && window.chrome.webview) });
if (o) {
  for (const n of ['obsSceneChanged','obsSceneListChanged','obsTransitionChanged','obsTransitionListChanged','obsSourceVisibleChanged','obsSourceActiveChanged',
    'obsRecordingStarting','obsRecordingStarted','obsRecordingStopping','obsRecordingStopped','obsStreamingStarting','obsStreamingStarted','obsStreamingStopping','obsStreamingStopped',
    'obsReplaybufferStarting','obsReplaybufferStarted','obsReplaybufferSaved','obsReplaybufferStopping','obsReplaybufferStopped','obsVirtualcamStarted','obsVirtualcamStopped','obsStudioModeEnabled'])
    window.addEventListener(n, (e) => log('event:' + n, e.detail));
  o.getControlLevel((l) => {
    log('level', l);
    o.getStatus((s) => log('status', s));
    o.getScenes((s) => log('scenes', s));
    o.getCurrentScene((s) => log('current', s));
    o.getTransitions((s) => log('transitions', s));
    o.getCurrentTransition((s) => log('transition', s));
  });
  window.cmd = async () => {
    const c = await (await fetch('/cmd?tag=' + tag)).json();
    if (c.name) { o[c.name](c.arg); log('ran', c.name); }
    setTimeout(window.cmd, 200);
  };
  window.cmd();
}
const b = document.getElementById('b'), i = document.getElementById('i'), s = document.getElementById('s');
b.addEventListener('click', (e) => log('click', [e.clientX, e.clientY]));
b.addEventListener('dblclick', () => log('dblclick'));
b.addEventListener('mouseover', () => log('hover'));
document.addEventListener('contextmenu', (e) => { e.preventDefault(); log('rightclick'); });
document.addEventListener('keydown', (e) => log('key', [e.key, e.ctrlKey, e.shiftKey]));
i.addEventListener('input', () => log('input', i.value));
document.getElementById('f').addEventListener('submit', (e) => { e.preventDefault(); log('submit', i.value); });
s.addEventListener('scroll', () => log('scroll', s.scrollTop));
</script>`;

const logs = [];
const queue = {};
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/log') {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => { logs.push(JSON.parse(body)); res.end('ok'); });
  } else if (url.pathname === '/cmd') {
    res.end(JSON.stringify(queue[url.searchParams.get('tag')]?.shift() ?? {}));
  } else {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(PAGE);
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const of = (tag, type) => logs.filter((l) => l.tag === tag && l.type === type).map((l) => l.data);
const until = async (f, ms = 8000) => {
  for (let t = 0; t < ms; t += 100) {
    if (f()) return true;
    await sleep(100);
  }
  return !!f();
};

spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=640x360:r=30:d=8', '-c:v', 'libx264', '-g', '30', '-pix_fmt', 'yuv420p', `${media}/clip.mp4`]);

let app;
let server0;
try {
  server0 = startServer(0); // the Local test receivers of the development template
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await sleep(1500);
  const types = (await app.req('source.types')).types;
  const browser = types.find((t) => t.category === 'browser').id;
  const scene = (await app.req('scene.create', { name: '페이지' })).sceneId;
  const other = (await app.req('scene.create', { name: '다른 장면' })).sceneId;
  await app.req('scene.select', { sceneId: scene });
  await sleep(600);
  const page = async (tag, level) => {
    const settings = { url: `${base}?tag=${tag}`, width: 800, height: 600, ...(level === undefined ? {} : { webpage_control_level: level }) };
    return app.req('source.create', { sceneId: scene, type: browser, name: tag, settings });
  };

  // ---- the API at the default level
  const low = await page('low');
  check('the page runs with window.obsstudio', (await until(() => of('low', 'status').length > 0, 20000)) && of('low', 'ready')[0].api, JSON.stringify(of('low', 'ready')));
  check('and without the program\'s own bridge', of('low', 'ready')[0]?.host === false);
  check('the default level reads the status only', of('low', 'level')[0] === 1 && of('low', 'scenes')[0] === null, JSON.stringify([of('low', 'level'), of('low', 'scenes')]));
  queue.low = [{ name: 'setCurrentScene', arg: '다른 장면' }, { name: 'startRecording' }];
  await until(() => of('low', 'ran').length === 2);
  await sleep(1200);
  check('it can neither switch scenes nor record', (await app.req('scene.list')).currentSceneId === scene && (await app.req('output.list')).recording.state === 'Idle');

  // ---- the highest level, chosen by the user for this source
  await page('all', 5);
  await until(() => of('all', 'transition').length > 0, 20000);
  check('the chosen level is reported', of('all', 'level')[0] === 5, JSON.stringify(of('all', 'level')));
  check('scenes are listed by name', (of('all', 'scenes')[0] ?? []).includes('다른 장면'), JSON.stringify(of('all', 'scenes')));
  check('the current scene has its size', of('all', 'current')[0]?.name === '페이지' && of('all', 'current')[0]?.width === 1920, JSON.stringify(of('all', 'current')));
  const names = of('all', 'transitions')[0] ?? [];
  check('all transitions are listed by name', names.length >= 6 && names.includes(of('all', 'transition')[0]), JSON.stringify([names, of('all', 'transition')]));
  const cut = (await app.req('transition.list')).types.find((t) => t.id === 'cut_transition').name;
  queue.all = [{ name: 'setCurrentTransition', arg: cut }];
  await until(() => of('all', 'event:obsTransitionChanged').length > 0);
  check('setCurrentTransition picks it by name', (await app.req('transition.list')).type === 'cut_transition' && of('all', 'event:obsTransitionChanged').at(-1)?.name === cut);
  await app.req('transition.add', { type: 'fade_to_color_transition', name: '흰 화면' });
  check('a new transition is announced', await until(() => of('all', 'event:obsTransitionListChanged').length > 0));
  queue.all = [{ name: 'startRecording' }];
  check('it can start a recording', await until(() => of('all', 'event:obsRecordingStarted').length > 0, 10000));
  check('starting is announced too', of('all', 'event:obsRecordingStarting').length > 0);
  queue.all = [{ name: 'stopRecording' }];
  check('and stop it', await until(() => of('all', 'event:obsRecordingStopped').length > 0, 15000) && of('all', 'event:obsRecordingStopping').length > 0);
  queue.all = [{ name: 'setCurrentScene', arg: '다른 장면' }];
  check('it can switch the scene', await until(() => of('all', 'event:obsSceneChanged').some((e) => e?.name === '다른 장면')) && (await app.req('scene.list')).currentSceneId === other);
  check('the page hears that it left the air', await until(() => of('all', 'event:obsSourceActiveChanged').some((e) => e?.active === false)));
  await app.req('scene.select', { sceneId: scene });
  check('and that it is back', await until(() => of('all', 'event:obsSourceActiveChanged').some((e) => e?.active === true)));

  // ---- streaming, replay buffer and virtual camera from the page (the events OBS pages listen for)
  const heard = (name, ms = 20000) => until(() => of('all', `event:${name}`).length > 0, ms);
  queue.all = [{ name: 'startStreaming' }];
  check('it can start streaming (local server)', (await heard('obsStreamingStarted')) && of('all', 'event:obsStreamingStarting').length > 0);
  queue.all = [{ name: 'startReplayBuffer' }];
  check('start the replay buffer', (await heard('obsReplaybufferStarted')) && of('all', 'event:obsReplaybufferStarting').length > 0);
  await sleep(2500);
  queue.all = [{ name: 'saveReplayBuffer' }];
  check('save a replay', await heard('obsReplaybufferSaved'));
  queue.all = [{ name: 'stopReplayBuffer' }];
  check('stop the replay buffer', (await heard('obsReplaybufferStopped')) && of('all', 'event:obsReplaybufferStopping').length > 0);
  queue.all = [{ name: 'stopStreaming' }];
  check('and stop streaming', (await heard('obsStreamingStopped')) && of('all', 'event:obsStreamingStopping').length > 0);
  queue.all = [{ name: 'startVirtualcam' }];
  check('start the virtual camera', await heard('obsVirtualcamStarted'));
  queue.all = [{ name: 'stopVirtualcam' }];
  check('and stop it', await heard('obsVirtualcamStopped'));
  queue.all = [{ name: 'getStatus' }];

  // ---- the interaction window: mouse, wheel, keyboard, form
  await app.req('projector.open', { type: 'interact', id: low.sourceId });
  await sleep(1200);
  const target = () => win(app.proc.pid, 'list').find((w) => w.class === 'BroadcastStudioProjector');
  const h = target().hwnd;
  const [cw, ch] = win(app.proc.pid, 'client', h);
  const k = Math.min(cw / 800, ch / 600);
  const at = (x, y) => [Math.round((cw - 800 * k) / 2 + x * k), Math.round((ch - 600 * k) / 2 + y * k)];
  const post = (msg, wparam, x, y, screen) => win(app.proc.pid, 'post', h, msg, wparam, ...at(x, y), ...(screen ? ['screen'] : []));
  const click = async (x, y) => {
    post(0x200, 0, x, y); // move
    post(0x201, 1, x, y); // left down
    post(0x202, 0, x, y); // left up
    await sleep(300);
  };
  await click(150, 90);
  check('a click reaches the button at its place', await until(() => of('low', 'click').some(([x, y]) => Math.abs(x - 150) <= 2 && Math.abs(y - 90) <= 2)), JSON.stringify(of('low', 'click')));
  check('hovering too', of('low', 'hover').length > 0);
  post(0x203, 1, 150, 90);
  post(0x202, 0, 150, 90);
  check('a double click', await until(() => of('low', 'dblclick').length > 0));
  post(0x204, 2, 600, 500);
  post(0x205, 0, 600, 500);
  check('a right click', await until(() => of('low', 'rightclick').length > 0));
  await click(150, 200); // the text field
  for (const c of 'ab 한글') post(0x102, c.codePointAt(0), 0, 0); // WM_CHAR, as typed or composed
  check('typed text arrives, Korean too', await until(() => of('low', 'input').at(-1) === 'ab 한글'), JSON.stringify(of('low', 'input').at(-1)));
  post(0x100, 8, 0, 0); // Backspace
  check('Backspace deletes', await until(() => of('low', 'input').at(-1) === 'ab 한'), JSON.stringify(of('low', 'input').at(-1)));
  for (const c of '조합') post(0x286, c.codePointAt(0), 0, 0); // WM_IME_CHAR: what an input method sends for a finished syllable
  check('characters handed over by an input method arrive', await until(() => of('low', 'input').at(-1) === 'ab 한조합'), JSON.stringify(of('low', 'input').at(-1)));
  post(0x100, 8, 0, 0);
  post(0x100, 8, 0, 0);
  await until(() => of('low', 'input').at(-1) === 'ab 한');
  post(0x100, 13, 0, 0); // Enter
  check('Enter submits the form', await until(() => of('low', 'submit')[0] === 'ab 한'), JSON.stringify(of('low', 'submit')));
  post(0x20a, ((-240 << 16) >>> 0), 200, 380, true); // wheel two notches down
  check('the wheel scrolls the box under the pointer', await until(() => of('low', 'scroll').at(-1) > 0), JSON.stringify(of('low', 'scroll').at(-1)));
  post(0x100, 27, 0, 0); // Escape belongs to the page
  await sleep(500);
  check('Escape goes to the page and leaves the window open', !!target() && of('low', 'key').some(([key]) => key === 'Escape'));
  win(app.proc.pid, 'shot', h, `${work}/interact.png`);
  check('a source without a page cannot be interacted with', !(await app.raw('projector.open', { type: 'interact', id: (await app.req('source.list', { sceneId: scene })).items.find((i) => i.name === 'all') ? scene : other })).ok);
  await app.req('projector.close');

  // ---- media playback
  const file = types.find((t) => t.category === 'media').id;
  const clip = await app.req('source.create', { sceneId: scene, type: file, name: '영상', settings: { is_local_file: true, local_file: `${media}/clip.mp4`, looping: false, restart_on_activate: true } });
  const info = () => app.req('source.media', { sourceId: clip.sourceId });
  const control = (action, timeMs) => app.req('source.mediaControl', { sourceId: clip.sourceId, action, ...(timeMs === undefined ? {} : { timeMs }) });
  const is = async (s) => {
    for (let t = 0; t < 40; t++) {
      if ((await info()).state === s) return true;
      await sleep(100);
    }
    return false;
  };
  check('a file plays when added', await is('playing'));
  await control('playPause');
  check('pause holds it', await is('paused'));
  // The state says "paused" before the decode thread has finished its current frame: let it settle, then compare.
  const early = (await info()).timeMs;
  await sleep(300);
  const held = (await info()).timeMs;
  await sleep(700);
  const later = (await info()).timeMs;
  check('the position does not move while paused', Math.abs(later - held) < 60, `at pause ${early}, +0.3 s ${held}, +1 s ${later}`);
  await control('seek', 5000);
  await sleep(600);
  check('seeking moves the position', Math.abs((await info()).timeMs - 5000) < 1100, `${(await info()).timeMs}`);
  await control('playPause');
  check('and resumes', await is('playing'));
  await control('stop');
  check('stop', (await is('stopped')) || (await is('ended')));
  await control('restart');
  await sleep(1200);
  check('restart plays from the beginning', (await info()).state === 'playing' && (await info()).timeMs < 2500, `${(await info()).timeMs}`);
  // A pause asked right after a restart must not be lost (patches/obs-33.0.3/0006).
  await control('restart');
  await control('playPause');
  await sleep(400);
  const stuck = (await info()).timeMs;
  await sleep(900);
  const moved = await info();
  check('a pause right after a restart holds', moved.state === 'paused' && Math.abs(moved.timeMs - stuck) < 60, `${moved.state} ${stuck} -> ${moved.timeMs}`);
  await control('restart');
  await sleep(300);
  check('and a restart after it plays again', await is('playing'));
  await sleep(2500);
  await app.req('scene.select', { sceneId: other });
  await sleep(1500);
  await app.req('scene.select', { sceneId: scene });
  await sleep(900);
  check('switching back starts it over (restart when shown)', (await info()).state === 'playing' && (await info()).timeMs < 2500, `${(await info()).timeMs}`);
  await control('seek', 7200);
  await sleep(2000);
  check('without repeat it ends', ['ended', 'stopped'].includes((await info()).state), (await info()).state);
  await app.req('source.setProperties', { sourceId: clip.sourceId, settings: { looping: true } });
  await control('restart');
  await sleep(500);
  await control('seek', 7200);
  await sleep(2000);
  const looped = await info();
  check('with repeat it starts again', looped.state === 'playing' && looped.timeMs < 3000, `${looped.state} ${looped.timeMs}`);

  // ---- capture device buttons (no device is chosen, so nothing is opened)
  const camera = types.find((t) => t.category === 'camera');
  const cam = await app.req('source.create', { sceneId: other, type: camera.id, name: '카메라' });
  const props = (await app.req('source.getProperties', { sourceId: cam.sourceId })).properties;
  const buttons = props.filter((p) => p.type === 'button');
  check('the driver configuration, crossbar and release buttons can be pressed', ['activate', 'video_config', 'xbar_config'].every((n) => buttons.some((b) => b.name === n && b.allowed)), JSON.stringify(buttons.map((b) => [b.name, b.allowed])));
  check('releasing the device runs', (await app.raw('source.pressButton', { sourceId: cam.sourceId, name: 'activate' })).ok);
  await app.quit();
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) await app.quit();
  server.close();
  server0?.kill(); // our own test receiver
  purgeKeys(data);
  console.log(`BROWSER_MEDIA passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
