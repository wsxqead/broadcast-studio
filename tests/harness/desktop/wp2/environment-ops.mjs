// Window, process and environment features (WP2 bundle 4): process priority, hiding our windows from screen
// capture, always on top, the fullscreen interface, browser dock windows, appearance and accessibility, the
// statistics window, the wizard's encoder trial and the command-line start-up options.
// Only our own windows are read or changed; screen pixels are compared in memory and not stored.
// Usage: node environment-ops.mjs <new workdir>  Env: BS_PREVIEW, BS_MEDIAMTX_EXE
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { EXE, PREVIEW, launch, sleep, purgeKeys, startServer, win } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const until = async (f, ms = 10000) => {
  for (let t = 0; t < ms; t += 200) {
    if (await f()) return true;
    await sleep(200);
  }
  return !!(await f());
};
const server = createServer((_q, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end('<!doctype html><title>dock</title><body style="background:#246">dock page</body>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

const windows = (app, cls) => win(app.proc.pid, 'list').filter((w) => !cls || w.class === cls);
const main = (app) => windows(app, 'BroadcastStudioMainWindow')[0];
const state = (app, hwnd) => win(app.proc.pid, 'state', hwnd);
const PRIORITY = { High: 0x80, AboveNormal: 0x8000, Normal: 0x20, BelowNormal: 0x4000, Idle: 0x40 };
const ui = (app, expression) => app.evaluate(expression);
const key = async (app, name, code, vk) => {
  await app.cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code, windowsVirtualKeyCode: vk });
  await app.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: vk });
};
// A page of another of our windows (panel / statistics), by the query in its address.
const pageOf = async (query) => {
  const list = await (await fetch('http://127.0.0.1:9223/json')).json();
  const t = list.find((x) => x.type === 'page' && x.url.includes(query));
  if (!t) return null;
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); };
  return {
    eval: (expression) => new Promise((r) => { const i = ++id; waiting.set(i, (m) => r(m.result?.result?.value)); ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })); }),
    shot: () => new Promise((r) => { const i = ++id; waiting.set(i, (m) => r(m.result?.data)); ws.send(JSON.stringify({ id: i, method: 'Page.captureScreenshot', params: { format: 'png' } })); }),
    close: () => ws.close(),
  };
};
const savePage = async (app, name) => writeFileSync(`${work}/${name}.png`, Buffer.from(await app.shot(), 'base64'));

let app;
let server0;
try {
  server0 = startServer(0);
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await sleep(1000);
  const h = main(app).hwnd;

  // ---- ADV-05 process priority
  check('normal priority at start', state(app, h).priority === PRIORITY.Normal, `${state(app, h).priority}`);
  const set = [];
  for (const p of ['High', 'AboveNormal', 'BelowNormal', 'Idle']) {
    await app.req('settings.set', { processPriority: p });
    set.push(state(app, h).priority === PRIORITY[p]);
  }
  check('every offered priority is applied to the process', set.every(Boolean), JSON.stringify(set));
  check('realtime is not offered', !(await app.raw('settings.set', { processPriority: 'Realtime' })).ok);
  await app.req('settings.set', { processPriority: 'AboveNormal' });

  // ---- ENV-08 always on top
  await app.req('settings.set', { alwaysOnTop: true });
  check('always on top', state(app, h).topmost && (await app.req('window.get')).alwaysOnTop);

  // ---- ADV-06 hide from capture
  await sleep(500);
  // Meters and the clock move between the two pictures, so "shown" still differs at some points.
  // Another window over ours (a Windows Security prompt once) or a minimized window makes the two screen
  // comparisons meaningless: they are then reported as not run, with what was in the way.
  const cover = win(app.proc.pid, 'covered', h);
  const blocked = cover.minimized || cover.share > 0.05;
  const why = blocked ? `SKIP screen comparison: ${cover.minimized ? 'minimized' : `covered ${(cover.share * 100).toFixed(0)}% by ${cover.classes.join()}`}` : '';
  const shownBefore = win(app.proc.pid, 'oncapture', h);
  await app.req('settings.set', { hideFromCapture: true });
  await sleep(700);
  check('the main window is excluded from capture', state(app, h).affinity === 0x11, `${state(app, h).affinity}`);
  const hiddenNow = win(app.proc.pid, 'oncapture', h);
  if (blocked) console.log(why);
  else check('a screen copy no longer shows it', shownBefore < 0.35 && hiddenNow > 0.85, `differing points before ${shownBefore.toFixed(2)}, hidden ${hiddenNow.toFixed(2)}`);
  await app.req('panel.open', { panel: 'mixer', title: '믹서' });
  await app.req('projector.open', { type: 'program' });
  await sleep(1200);
  const later = windows(app).filter((w) => w.hwnd !== h).map((w) => [w.class, state(app, w.hwnd).affinity]);
  check('windows opened later are excluded too', later.length >= 2 && later.every(([, a]) => a === 0x11), JSON.stringify(later));
  await app.req('projector.close');
  await app.req('panel.close', { panel: 'mixer' });
  await app.req('settings.set', { hideFromCapture: false });
  await sleep(500);
  check('turned off again', state(app, h).affinity === 0 && (blocked || win(app.proc.pid, 'oncapture', h) < 0.35));

  // ---- ENV-08 fullscreen
  const before = state(app, h);
  await ui(app, `(window.__full = [], window.chrome.webview.addEventListener('message', (e) => e.data.event === 'window.changed' && window.__full.push(e.data.data.fullscreen)), 0)`);
  await key(app, 'F11', 'F11', 122);
  check('F11 covers the monitor without a frame', await until(() => { const s = state(app, h); return !s.caption && JSON.stringify(s.rect) === JSON.stringify(s.monitor); }), JSON.stringify(state(app, h)));
  await sleep(1200);
  const inside = () => {
    const w = main(app);
    const preview = w.children.find((c) => c.class.includes('Preview'));
    if (!preview) return false;
    const [x, y, cw, ch] = preview.rect;
    return cw > 200 && ch > 100 && x >= w.rect[0] && y >= w.rect[1] && x + cw <= w.rect[0] + w.rect[2] && y + ch <= w.rect[1] + w.rect[3];
  };
  check('the native preview stays inside the window', inside(), JSON.stringify(main(app).children));
  await savePage(app, 'fullscreen');
  win(app.proc.pid, 'shot', h, `${work}/fullscreen-window.png`); // with the native preview
  await app.req('window.fullscreen', { on: false });
  await sleep(1000);
  const restored = state(app, h);
  check('leaving restores frame and place', restored.caption && JSON.stringify(restored.rect) === JSON.stringify(before.rect), JSON.stringify([before.rect, restored.rect]));
  check('and the preview follows', inside(), JSON.stringify(main(app).children));
  check('the page hears both changes', JSON.stringify(await ui(app, 'window.__full')) === '[true,false]', JSON.stringify(await ui(app, 'window.__full')));

  // ---- ENV-04 browser dock windows
  const dock = await app.req('dock.create', { name: '시험 도크', url, floating: true });
  const dockWindow = () => windows(app, 'BroadcastStudioDock')[0] ?? windows(app).find((w) => !w.class.startsWith('BroadcastStudioMain') && w.class.includes('Dock'));
  check('a browser dock opens in its own window', await until(() => !!dockWindow()), JSON.stringify(windows(app).map((w) => w.class)));
  if (dockWindow()) {
    win(app.proc.pid, 'move', dockWindow().hwnd, 60, 90, 520, 600);
    win(app.proc.pid, 'post', dockWindow().hwnd, 0x232, 0, 0, 0); // WM_EXITSIZEMOVE: what ends a drag by the user
    await sleep(500);
  }
  await app.req('dock.update', { id: dock.id, floating: false, side: 'right' });
  check('docks again', await until(() => !dockWindow()));
  await app.req('dock.update', { id: dock.id, floating: true });
  check('and detaches again', await until(() => !!dockWindow()));

  // ---- STA-01 statistics window
  await app.req('recording.start');
  await app.req('output.startAll');
  await app.req('panel.open', { panel: 'stats', title: '통계', x: 100, y: 100, width: 520, height: 760 });
  await sleep(4000);
  const stats = await pageOf('panel=stats');
  const rows = async () => JSON.parse((await stats.eval(`JSON.stringify(Object.fromEntries([...document.querySelectorAll('[data-testid^="stat-"]')].filter((r) => r.tagName === 'TR').map((r) => [r.dataset.testid.slice(5), r.querySelector('td').textContent])))`)) ?? '{}');
  const r = stats ? await rows() : {};
  check('the statistics window shows the engine numbers', /%/.test(r.cpu ?? '') && /MB/.test(r.memory ?? '') && /GB/.test(r.disk ?? '') && /\/ \d+/.test(r.fps ?? '') && /ms/.test(r.render ?? '') && /\//.test(r.lagged ?? '') && /\//.test(r.skipped ?? ''), JSON.stringify(r));
  check('and the output numbers', /kbps/.test(r.bitrate ?? '') && /MB/.test(r.data ?? '') && r.dropped !== undefined, JSON.stringify(r));
  check('with the remaining recording time', /시간|h/.test(r.diskTime ?? ''), r.diskTime);
  const numbers = await app.req('stats.get');
  check('the process numbers are plausible', numbers.cpuReady && numbers.cpuPercent >= 0 && numbers.cpuPercent < 100 && numbers.memoryMB > 50 && numbers.diskFreeMB > 100 && numbers.targetFps > 0 && numbers.encodedFrames > 0, JSON.stringify(numbers));
  await stats.eval(`document.querySelector('[data-testid=stats-reset]').click()`);
  await sleep(1300);
  const after = await rows();
  const totalOf = (t) => Number(/\/ (\d+)/.exec(t ?? '')?.[1] ?? NaN);
  check('reset starts the counters over', totalOf(after.lagged) < totalOf(r.lagged), JSON.stringify([r.lagged, after.lagged]));
  writeFileSync(`${work}/stats.png`, Buffer.from(await stats.shot(), 'base64'));
  stats.close();
  check('it is its own window', windows(app, 'BroadcastStudioPanelWindow').length === 1);

  // ---- ENV-11 the trial is refused on air
  const encoders = (await app.req('engine.getState')).capabilities.videoEncoders.map((e) => ({ id: e.id }));
  const onAir = await app.raw('encoderTest.start', { encoders, width: 1280, height: 720, bitrateKbps: 3000 });
  check('no encoder trial while on air', !onAir.ok, JSON.stringify(onAir.error));
  await app.req('output.stopAll');
  await app.req('recording.stop');
  await app.req('panel.close', { panel: 'stats' });
  check('closing the window leaves none behind', await until(() => windows(app, 'BroadcastStudioPanelWindow').length === 0));
  await until(async () => (await app.req('output.list')).outputs.every((o) => o.state === 'Idle'), 20000);
  await sleep(2000);
  await ui(app, `(window.__trial = null, window.chrome.webview.addEventListener('message', (e) => e.data.event === 'encoderTest.result' && (window.__trial = e.data.data)), 0)`);
  await app.req('encoderTest.start', { encoders, width: 1280, height: 720, bitrateKbps: 3000 });
  await until(async () => !!(await ui(app, 'window.__trial')), 60000);
  const trial = await ui(app, 'window.__trial');
  const good = trial?.results?.filter((x) => x.ok) ?? [];
  check('the trial encodes with the H.264 encoders', good.length >= 1 && good.every((x) => x.frames > 60), JSON.stringify(trial));
  const left = await app.req('output.list');
  const running = [...left.outputs.filter((o) => !['Idle', 'Failed'].includes(o.state)).map((o) => `${o.name}:${o.state}`),
    ...['recording', 'replay'].filter((k) => left[k].state !== 'Idle').map((k) => `${k}:${left[k].state}`)];
  check('nothing is left running after it', running.length === 0, JSON.stringify(running));

  // ---- ENV-09 appearance and accessibility
  const style = () => ui(app, `JSON.stringify({ size: getComputedStyle(document.body).fontSize, text: document.documentElement.dataset.text, contrast: document.documentElement.dataset.contrast, cvd: document.documentElement.dataset.cvd, muted: getComputedStyle(document.documentElement).getPropertyValue('--color-text-muted').trim(), live: getComputedStyle(document.documentElement).getPropertyValue('--color-live').trim(), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth })`).then(JSON.parse);
  const base = await style();
  await app.click('[data-testid=tool-settings]');
  await sleep(600);
  check('the settings dialog takes the keyboard focus', await ui(app, `!!document.activeElement?.closest('.ui-dialog')`));
  for (let i = 0; i < 40; i++) await key(app, 'Tab', 'Tab', 9);
  check('and Tab stays inside it', await ui(app, `!!document.activeElement?.closest('.ui-dialog')`));
  const choose = (testid, value) => ui(app, `(() => { const s = document.querySelector('[data-testid=${testid}]'); const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set; set.call(s, '${value}'); s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await choose('opt-textScale', '130');
  await choose('opt-density', 'comfortable');
  await app.click('[data-testid=opt-highContrast]');
  await app.click('[data-testid=opt-colorAssist]');
  await sleep(800);
  check('tab names stay on one line at the large text size', await ui(app, `[...document.querySelectorAll('.ui-dialog .ui-tabs__tab')].every((b) => b.scrollHeight <= b.clientHeight + 2 && b.getClientRects().length === 1 && getComputedStyle(b).whiteSpace === 'nowrap')`));
  await savePage(app, 'settings-appearance');
  await app.click('.ui-dialog__actions button');
  await sleep(900);
  const big = await style();
  check('text size, contrast and colour assist apply', big.size === '17px' && big.contrast === 'high' && big.cvd === 'on' && big.muted !== base.muted && big.live !== base.live, JSON.stringify([base, big]));
  check('without a horizontal overflow', big.overflow <= 0, `${big.overflow}`);
  check('and the preview stays inside the window', inside(), JSON.stringify(main(app).children));
  await savePage(app, 'large-text');
  const saved = await app.req('settings.get');
  check('saved with the settings', saved.textScale === '130' && saved.density === 'comfortable' && saved.highContrast && saved.colorAssist);

  // ---- names for the start-up test
  const second = (await app.req('scene.create', { name: '시작 장면' })).sceneId;
  await app.req('scene.select', { sceneId: (await app.req('scene.list')).scenes[0].id ?? second });
  const profiles = (await app.req('config.list')).items.profile;
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);

  // ---- restart: what is remembered
  const workspaces = `${data}/settings/workspaces`;
  app = await launch(data, { args: ['--dev-template'] });
  await sleep(2500);
  const h2 = main(app).hwnd;
  const s2 = state(app, h2);
  check('priority and always-on-top return after a restart', s2.priority === PRIORITY.AboveNormal && s2.topmost, JSON.stringify([s2.priority, s2.topmost]));
  const again = await style();
  check('appearance too', again.size === '17px' && again.contrast === 'high', JSON.stringify(again));
  await until(() => windows(app).some((w) => w.class.includes('Dock')));
  const back = windows(app).find((w) => w.class.includes('Dock'));
  check('the dock window returns to its place', !!back && JSON.stringify(back.rect) === JSON.stringify([60, 90, 520, 600]), JSON.stringify(back?.rect));
  await app.quit();
  let edited = 0;
  for (const f of readdirSync(workspaces).filter((n) => n.endsWith('.json'))) {
    const doc = JSON.parse(readFileSync(`${workspaces}/${f}`, 'utf8'));
    for (const d of doc.docks ?? []) if (d.floatRect) { d.floatRect.x = -30000; edited++; }
    writeFileSync(`${workspaces}/${f}`, JSON.stringify(doc));
  }
  check('the saved place was moved off every monitor for this test', edited === 1, `${edited}`);
  app = await launch(data, { args: ['--dev-template'] });
  await until(() => windows(app).some((w) => w.class.includes('Dock')));
  await sleep(800);
  const moved = windows(app).find((w) => w.class.includes('Dock'));
  check('a place on no monitor is replaced by one on screen', !!moved && moved.rect[0] > -1000, JSON.stringify(moved?.rect));
  await app.req('settings.set', { alwaysOnTop: false, textScale: '100', density: 'normal', highContrast: false, colorAssist: false, processPriority: 'Normal' });
  await app.quit();

  // ---- ENV-12 start-up options
  app = await launch(data, { args: ['--dev-template', '--startrecording', '--startstreaming', '--startreplaybuffer', '--studio-mode', '--scene', '시작 장면', '--profile', profiles[0].name, '--always-on-top'] });
  const started = await until(async () => { const l = await app.req('output.list'); return l.recording.state === 'Streaming' && l.outputs.some((o) => o.state === 'Streaming') && l.replay.state === 'Streaming'; }, 30000);
  check('--startrecording, --startstreaming and --startreplaybuffer', started, JSON.stringify(await app.req('output.list')).slice(0, 300));
  const scenes = (await app.req('engine.getState')).scenes;
  const shown = scenes.studio?.enabled ? scenes.scenes.find((x) => x.id === scenes.currentSceneId)?.name : '';
  check('--studio-mode with --scene', scenes.studio?.enabled && JSON.stringify(scenes).includes('시작 장면') && !!shown, JSON.stringify(scenes.studio));
  check('--always-on-top without saving it', state(app, main(app).hwnd).topmost && !(await app.req('settings.get')).alwaysOnTop);

  // ---- the stop-streaming shortcut needs two presses
  // The page reads the shortcuts when it starts (and from its own dialog), so set them and start again.
  await app.req('hotkey.set', { bindings: [{ action: 'stream.stop', code: 'F9' }] });
  await app.quit();
  app = await launch(data, { args: ['--dev-template', '--startstreaming', '--startrecording'] });
  await until(async () => (await app.req('output.list')).outputs.some((o) => o.state === 'Streaming'), 30000);
  await sleep(1500);
  // Later notices replace the status bar text, so collect every one that appears.
  await ui(app, `(window.__notes = [], new MutationObserver(() => window.__notes.push(document.querySelector('.statusbar__notice')?.textContent ?? '')).observe(document.body, { subtree: true, childList: true, characterData: true }), 0)`);
  await key(app, 'F9', 'F9', 120);
  await sleep(1500);
  const live = async () => (await app.req('output.list')).outputs.filter((o) => o.state !== 'Idle' && o.state !== 'Failed').length;
  check('one press does not stop the stream', (await live()) > 0, `${await live()}`);
  check('and says to press again', await ui(app, `window.__notes.some((t) => t.includes('한 번 더'))`), JSON.stringify([...new Set(await ui(app, 'window.__notes'))]));
  await sleep(1000);
  await key(app, 'F9', 'F9', 120);
  await key(app, 'F9', 'F9', 120);
  check('two presses do', await until(async () => (await live()) === 0, 15000));
  await app.req('recording.stop');
  await app.req('hotkey.set', { bindings: [] });
  await sleep(1500);
  await app.quit();

  app = await launch(data, { args: ['--dev-template', '--minimize-to-tray'] });
  const hidden = () => win(app.proc.pid, 'list').every((w) => w.class !== 'BroadcastStudioMainWindow');
  check('--minimize-to-tray starts hidden', await until(hidden, 8000), JSON.stringify(win(app.proc.pid, 'list').map((w) => w.class)));
  await app.quit();
  check('and quits normally', app.exit === 0, `${app.exit}`);

  // ---- ENV-11 the trial inside the setup wizard (first run of a new data folder)
  app = await launch(`${work}/wizard`, { args: ['--first-run'] });
  await until(() => ui(app, `!!document.querySelector('[data-testid=welcome-wizard]')`), 20000);
  await app.click('[data-testid=welcome-wizard]');
  await until(() => ui(app, `!!document.querySelector('[data-testid=wizard]')`), 20000);
  for (let i = 0; i < 8 && (await ui(app, `document.querySelector('[data-testid=wizard]')?.dataset.step`)) !== 'hardware'; i++) {
    await app.click('[data-testid=wiz-next]');
    await sleep(400);
  }
  await app.click('[data-testid=wiz-trial-run]');
  check('the wizard runs the trial and shows a suggestion', await until(() => ui(app, `!!document.querySelector('[data-testid=wiz-trial-pick]')`), 60000), await ui(app, `document.querySelector('[data-testid=wiz-trial]')?.textContent`));
  await savePage(app, 'wizard-trial');
  // The suggestion can be taken over (ENV-11). "One step lower" is offered only when no encoder worked.
  if (await ui(app, `!!document.querySelector('[data-testid=wiz-trial-use]')`)) await app.click('[data-testid=wiz-trial-use]');
  check('the suggested encoder is the one the wizard uses', await until(() => ui(app, `!document.querySelector('[data-testid=wiz-trial-use]') && (document.querySelector('[data-testid=wiz-trial]')?.textContent ?? '').includes('새 채널에 사용합니다')`), 3000), await ui(app, `document.querySelector('[data-testid=wiz-trial]')?.textContent`));
  check('a working trial does not offer a lower setting', await ui(app, `!document.querySelector('[data-testid=wiz-trial-lower]')`));
  await app.quit();
  purgeKeys(`${work}/wizard`);

  // ---- portable: everything beside the program (this staged test folder)
  const portableSettings = `${PREVIEW}/settings`;
  const hadSettings = existsSync(portableSettings);
  if (!hadSettings) {
    const p = spawn(EXE, ['--qt', '--portable', '--exit-after-ms', '3000'], { cwd: `${PREVIEW}/runtime/bin/64bit`, stdio: 'ignore' });
    const code = await Promise.race([new Promise((r) => p.on('exit', r)), sleep(60000).then(() => (p.kill(), 'timeout'))]);
    check('--portable keeps the settings beside the program', code === 0 && existsSync(`${portableSettings}/app.json`), `${code}`);
    purgeKeys(PREVIEW);
    rmSync(portableSettings, { recursive: true, force: true }); // made by this test a moment ago
  } else check('--portable (skipped: the folder already has settings)', false);
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) await app.quit();
  server.close();
  server0?.kill();
  purgeKeys(data);
  console.log(`ENVIRONMENT_OPS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
