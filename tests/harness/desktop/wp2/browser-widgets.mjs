// What donation alerts and chat widgets need from a browser source (WP2 bundle 3), with a local page: a
// transparent background, custom CSS, fetch, server-sent events, WebSocket, storage that survives a restart,
// alert sound in the program mix, "shut down when hidden" and "refresh when shown". All traffic stays on 127.0.0.1.
// Usage: node browser-widgets.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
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

const PAGE = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}#box{position:absolute;left:760px;top:390px;width:400px;height:300px;background:rgb(0,200,0)}</style>
<div id="box"></div><script>
const log = (type, data) => fetch('/log', { method: 'POST', body: JSON.stringify({ type, data: data === undefined ? null : data }) });
log('load', { visits: Number(localStorage.getItem('visits') || 0), cookie: document.cookie });
localStorage.setItem('visits', Number(localStorage.getItem('visits') || 0) + 1);
document.cookie = 'seen=1; max-age=3600';
fetch('/json').then((r) => r.json()).then((j) => log('fetch', j.ok));
new EventSource('/sse').onmessage = (e) => log('sse', e.data);
const ws = new WebSocket('ws://' + location.host + '/ws');
ws.onmessage = (e) => log('ws', e.data);
document.addEventListener('visibilitychange', () => log('visibility', document.visibilityState));
if (location.search === '?sound') {
  const a = new AudioContext(), o = a.createOscillator(), g = a.createGain();
  g.gain.value = 0.2; o.frequency.value = 440; o.connect(g).connect(a.destination); o.start();
  a.resume().then(() => log('audio', a.state));
}
</script>`;

const logs = [];
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/log') {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => { logs.push(JSON.parse(body)); res.end('ok'); });
  } else if (url.pathname === '/json') res.end('{"ok":true}');
  else if (url.pathname === '/sse') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    res.write('data: from-server\n\n');
  } else {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(PAGE);
  }
});
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const text = Buffer.from('chat-message');
  socket.write(Buffer.concat([Buffer.from([0x81, text.length]), text]));
  socket.on('error', () => {});
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;
const of = (type) => logs.filter((l) => l.type === type).map((l) => l.data);
const until = async (f, ms = 10000) => {
  for (let t = 0; t < ms; t += 100) {
    if (await f()) return true;
    await sleep(100);
  }
  return !!(await f());
};
const pixel = (file, x, y) => [...spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-i', file, '-vf', `crop=4:4:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']).stdout];
const near = (c, want) => c.length === 3 && c.every((v, i) => Math.abs(v - want[i]) < 30);

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await sleep(1500);
  const types = (await app.req('source.types')).types;
  const browser = types.find((t) => t.category === 'browser').id;
  const color = types.find((t) => t.category === 'color').id;
  const scene = (await app.req('scene.create', { name: '위젯' })).sceneId;
  const other = (await app.req('scene.create', { name: '빈 장면' })).sceneId;
  await app.req('scene.select', { sceneId: scene });
  await app.req('source.create', { sceneId: scene, type: color, name: '바탕', settings: { color: 0xffff0000, width: 1920, height: 1080 } }); // blue (ABGR)
  const page = await app.req('source.create', { sceneId: scene, type: browser, name: '위젯 페이지', settings: { url: base, width: 1920, height: 1080 } });
  const set = (settings) => app.req('source.setProperties', { sourceId: page.sourceId, settings });
  check('the page loads', await until(() => of('load').length === 1, 20000));
  check('fetch', await until(() => of('fetch')[0] === true));
  check('server-sent events', await until(() => of('sse')[0] === 'from-server'));
  check('WebSocket messages', await until(() => of('ws')[0] === 'chat-message'));
  await sleep(1500);
  const shot = async () => {
    const { file } = await app.req('screenshot.take');
    await sleep(1200);
    return `${data}/recordings/${file}`;
  };
  let file = await shot();
  check('the page is drawn', near(pixel(file, 960, 540), [0, 200, 0]), JSON.stringify(pixel(file, 960, 540)));
  check('its transparent background shows the source under it', near(pixel(file, 100, 100), [0, 0, 255]), JSON.stringify(pixel(file, 100, 100)));
  await set({ css: '#box { background: rgb(200,0,0) !important; }' });
  await sleep(3000);
  file = await shot();
  check('custom CSS applies', near(pixel(file, 960, 540), [200, 0, 0]), JSON.stringify(pixel(file, 960, 540)));

  // ---- alert sound goes into the program mix only when the source controls its audio
  await set({ url: `${base}?sound`, reroute_audio: true });
  check('sound starts without a click', await until(() => of('audio')[0] === 'running'), JSON.stringify(of('audio')));
  await app.evaluate(`window.__lv=[]; window.chrome.webview.addEventListener('message',(e)=>{ if(e.data.event==='audio.level') window.__lv.push(...e.data.data.levels) }); 1`);
  await sleep(2000);
  const heard = async () => JSON.parse(await app.evaluate('JSON.stringify(window.__lv)')).filter((l) => l.id === page.sourceId);
  const channels = (await app.req('audio.list')).channels;
  const channel = channels.find((c) => c.id === page.sourceId);
  check('the page has its own fader in the mixer', !!channel, JSON.stringify(channels.map((c) => c.name)));
  const loud = await heard();
  const top = JSON.stringify(loud.at(-1) ?? null);
  check('its level moves in the mixer', loud.some((l) => Object.values(l).flat().some((v) => typeof v === 'number' && v > -40 && v < 0)), top);
  console.log(`INFO level ${top}`);

  // ---- hidden and shown
  await set({ url: base, shutdown: true, reroute_audio: false });
  await sleep(2500);
  const loads = of('load').length;
  await app.req('scene.select', { sceneId: other });
  await sleep(2000);
  await app.req('scene.select', { sceneId: scene });
  check('"shut down when hidden" loads the page again', await until(() => of('load').length === loads + 1), `${loads} -> ${of('load').length}`);
  await set({ shutdown: false, restart_when_active: true });
  await sleep(2500);
  const again = of('load').length;
  await app.req('scene.select', { sceneId: other });
  await sleep(2000);
  await app.req('scene.select', { sceneId: scene });
  check('"refresh when shown" does too', await until(() => of('load').length === again + 1), `${again} -> ${of('load').length}`);

  // ---- a restart of the program keeps what the page stored
  const visits = of('load').at(-1).visits;
  await sleep(2000);
  await app.quit();
  const before = of('load').length;
  app = await launch(data, {});
  check('after a restart the page loads again', await until(() => of('load').length > before, 20000));
  const last = of('load').at(-1);
  check('with its local storage and cookie', last.visits > visits && last.cookie.includes('seen=1'), JSON.stringify([visits, last]));
  await app.quit();
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) await app.quit();
  server.closeAllConnections();
  server.close();
  purgeKeys(data);
  console.log(`BROWSER_WIDGETS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
