// Virtual participants for the co-broadcast tests: our own headless Edge processes with a fake camera and
// microphone (a solid colour and a tone of their own) and no sound output. Env: BS_FFMPEG_BIN, BS_EDGE.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { loadConfig } from '../../../apps/collab-server/src/config.mjs';
import { startServer } from '../../../apps/collab-server/src/server.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EDGE = process.env.BS_EDGE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
export const FFMPEG = `${process.env.BS_FFMPEG_BIN ?? 'C:/ffmpeg/bin'}/ffmpeg.exe`;

export const COLOURS = ['red', 'lime', 'blue', 'yellow', 'magenta', 'cyan', 'orange', 'white'];
export const RGB = { red: [255, 0, 0], lime: [0, 255, 0], blue: [0, 0, 255], yellow: [255, 255, 0], magenta: [255, 0, 255], cyan: [0, 255, 255], orange: [255, 165, 0], white: [255, 255, 255] };
export const TONES = [400, 620, 840, 1060, 1280, 1500, 1720, 1940];

export function fakeMedia(work, i) {
  mkdirSync(work, { recursive: true });
  const video = `${work}/cam${i}.y4m`;
  const audio = `${work}/mic${i}.wav`;
  if (!existsSync(video)) spawnSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${COLOURS[i]}:s=1280x720:r=15:d=1`, '-pix_fmt', 'yuv420p', video]);
  if (!existsSync(audio)) spawnSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${TONES[i]}:sample_rate=48000:d=5`, '-ac', '1', '-c:a', 'pcm_s16le', audio]);
  return { video, audio };
}

export async function collabServer(work, over = {}) {
  const cfg = loadConfig(`${work}/server`, { port: 7990, livekit: { port: 7980, tcpPort: 7981, udpPort: 7982 }, relay: { srtPort: 8990, rtmpPort: 1996, whipPort: 8989, whipUdpPort: 8289, apiPort: 9996 }, ...over });
  const app = await startServer(cfg);
  const host = async (method, path, body) => {
    const res = await fetch(`${cfg.publicUrl}/api${path}`, { method, headers: { authorization: `Bearer ${cfg.secrets.hostKey}` }, body: body ? JSON.stringify(body) : undefined });
    const value = await res.json();
    if (!res.ok) throw new Error(`${method} ${path}: ${value.error}`);
    return value;
  };
  return { cfg, app, host, stop: () => app.stop() };
}

async function cdp(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); waiting.delete(m.id); };
  const send = (method, params) => new Promise((r) => {
    const n = ++id;
    const timer = setTimeout(() => { waiting.delete(n); r({ error: { message: `${method}: timeout` } }); }, 30000);
    waiting.set(n, (m) => { clearTimeout(timer); r(m); });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evaluate = async (expression) => {
    const m = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (!m.result) throw new Error(m.error?.message ?? 'no result');
    if (m.result.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description ?? 'eval error');
    return m.result.result.value;
  };
  return { ws, send, evaluate };
}

let nextPort = 9400;
export async function browser(work, i, url, { mobile = false } = {}) {
  const media = fakeMedia(work, i);
  const port = nextPort++;
  const proc = spawn(EDGE, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${work}/edge${port}`, '--no-first-run', '--no-default-browser-check',
    '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-video-capture=${media.video}`, `--use-file-for-fake-audio-capture=${media.audio}`,
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--window-size=1000,800', 'about:blank',
  ], { stdio: 'ignore' });
  let page;
  for (let t = 0; t < 60 && !page; t++) {
    await sleep(250);
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'); } catch { /* not up yet */ }
  }
  if (!page) { proc.kill(); throw new Error('browser did not start'); }
  const c = await cdp(page);
  if (mobile) {
    await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await c.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36' });
  }
  await c.send('Page.enable');
  await c.send('Page.navigate', { url });
  const until = async (expression, ms = 15000) => {
    for (let t = 0; t < ms; t += 200) {
      if (await c.evaluate(expression).catch(() => false)) return true;
      await sleep(200);
    }
    return false;
  };
  return {
    pid: proc.pid,
    profile: `${work}/edge${port}`,
    ...c,
    until,
    shot: async (file) => {
      const { writeFileSync } = await import('node:fs');
      const r = await c.send('Page.captureScreenshot', { format: 'png' });
      if (r.result?.data) writeFileSync(file, Buffer.from(r.result.data, 'base64'));
    },
    navigate: (u) => c.send('Page.navigate', { url: u }),
    close: async () => {
      await c.send('Browser.close').catch(() => undefined);
      c.ws.close();
      await sleep(200);
      proc.kill();
    },
  };
}

/** Fills the join form of a guest and asks to come in. */
export async function joinAs(page, name, { external = false } = {}) {
  if (!(await page.until(`!!document.querySelector('#name')`))) throw new Error('no join form');
  await page.evaluate(`(() => {
    const input = document.querySelector('#name');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(name)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    if (${external}) document.querySelector('#external').click();
  })()`);
  await sleep(300);
  await page.evaluate(`document.querySelector('button[type=submit]').click()`);
}

export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

export function checker() {
  let pass = 0;
  let fail = 0;
  const check = (name, ok, detail = '') => {
    ok ? pass++ : fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  };
  return { check, done: (tag) => { console.log(`${tag} passed=${pass}/${pass + fail}`); return fail; } };
}
