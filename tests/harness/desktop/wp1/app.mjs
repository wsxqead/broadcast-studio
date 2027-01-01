// WP1 test driver: starts OUR app with its own data folder and talks to it over a loopback-only CDP port.
// Env: BS_PREVIEW (staged preview folder), BS_MEDIAMTX_EXE. Node 22+ (global WebSocket). No packages.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PREVIEW = process.env.BS_PREVIEW;
export const EXE = `${PREVIEW}/runtime/bin/64bit/broadcast-studio-desktop.exe`;
const HERE = dirname(fileURLToPath(import.meta.url));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const win32 = (p) => p.replaceAll('/', '\\');

export function startServer(i = 0) {
  return spawn(process.env.BS_MEDIAMTX_EXE, ['mediamtx.yml'], { cwd: `${PREVIEW}/servers/srv${i}`, stdio: 'ignore' });
}

/** Window helper (win.py): only windows of the given PID are touched. */
export function win(pid, ...args) {
  const r = spawnSync('py', ['-I', join(HERE, 'win.py'), String(pid), ...args.map(String)], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`win.py ${args.join(' ')}: ${r.stderr}`);
  return JSON.parse(r.stdout || 'null');
}

const CDP_TIMEOUT_MS = 60000; // longer than the page's own 30 s command timeout

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let cid = 0;
  const waiting = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); waiting.delete(m.id); };
  // A dead or hung app must fail the call instead of leaving the test waiting for ever.
  const gone = (why) => { for (const done of waiting.values()) done({ error: { message: why } }); waiting.clear(); };
  ws.onclose = () => gone('the app closed the connection');
  ws.onerror = () => gone('connection error');
  const cdp = (method, params) => new Promise((r) => {
    if (ws.readyState !== WebSocket.OPEN) { r({ error: { message: 'the app closed the connection' } }); return; }
    const id = ++cid;
    const timer = setTimeout(() => { waiting.delete(id); r({ error: { message: `${method}: no answer in ${CDP_TIMEOUT_MS / 1000} s` } }); }, CDP_TIMEOUT_MS);
    waiting.set(id, (m) => { clearTimeout(timer); r(m); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const m = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (!m.result) throw new Error(`CDP ${m.error?.message ?? 'no result'}`); // e.g. the page was replaced
    if (m.result?.exceptionDetails) throw new Error(m.result.exceptionDetails.exception?.description ?? 'eval error');
    return m.result.result.value;
  };
  return { ws, cdp, evaluate };
}

export async function launch(dataDir, { args = ['--dev-template'], port = 9223, browserArgs = '' } = {}) {
  mkdirSync(dataDir, { recursive: true });
  const proc = spawn(EXE, ['--qt', '--data-dir', win32(dataDir), ...args], {
    cwd: `${PREVIEW}/runtime/bin/64bit`,
    stdio: 'ignore',
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} ${browserArgs}`.trim() },
  });
  const app = { proc, pid: proc.pid, exit: null };
  proc.on('exit', (c, signal) => { app.exit = c ?? signal ?? 'gone'; });
  // With --dev-url the page comes from that dev server instead of the packaged UI.
  const home = args.includes('--dev-url') ? args[args.indexOf('--dev-url') + 1] : 'https://app.';
  const targets = async () => (await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(5000) })).json()).filter((t) => t.type === 'page' && t.url.startsWith(home));
  let main;
  for (let i = 0; i < 80 && !main; i++) {
    await sleep(500);
    try { main = (await targets()).find((t) => !t.url.includes('panel=')); } catch { /* not up yet */ }
  }
  if (!main) { proc.kill(); throw new Error('no CDP page'); }
  const page = await connect(main);
  process.once('exit', () => app.exit === null && proc.kill());
  app.evaluate = page.evaluate;
  app.cdp = page.cdp;
  app.shot = async () => (await page.cdp('Page.captureScreenshot', { format: 'png' })).result?.data; // our window's web page only
  // The document can still be replaced right after its target appears, so the helper is installed in the same
  // evaluation as each call. It also keeps every engine event in window.__ev.
  const install = `window.__wp ??= (() => { let n = 900000; const p = new Map(); window.__ev = [];
    window.chrome.webview.addEventListener('message', (e) => { const m = e.data; if (m && m.type === 'evt' && !/level|stats/.test(m.event)) window.__ev.push(m);
      if (m && m.type === 'res' && p.has(m.id)) { p.get(m.id)(m); p.delete(m.id); } });
    return (cmd, params) => new Promise((res, rej) => { const id = ++n; const t = setTimeout(() => rej(new Error(cmd + ' timeout')), 30000);
      p.set(id, (m) => { clearTimeout(t); res(m); }); window.chrome.webview.postMessage(JSON.stringify({ v: 1, type: 'req', id, cmd, params })); }); })();`;
  for (let i = 0; i < 60 && (await page.evaluate('document.readyState')) !== 'complete'; i++) await sleep(250);
  app.raw = (cmd, params = {}) => page.evaluate(`${install} window.__wp(${JSON.stringify(cmd)}, ${JSON.stringify(params)})`);
  app.req = async (cmd, params = {}) => {
    const m = await app.raw(cmd, params);
    if (!m.ok) throw new Error(`${cmd}: ${JSON.stringify(m.error)}`);
    return m.result ?? {};
  };
  /** Clicks the first element matching the selector whose text contains `text`. */
  app.click = (selector, text = '') => page.evaluate(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((x) => (x.textContent + ' ' + (x.getAttribute('aria-label') ?? '') + ' ' + (x.title ?? '')).includes(${JSON.stringify(text)}));
    if (!e) return false; e.click(); return true; })()`);
  for (let i = 0; i < 60; i++) {
    // Early in start-up the page can still be replaced under an evaluation: try again.
    if ((await app.req('engine.getState').catch(() => ({}))).ready) break;
    await sleep(500);
  }
  app.quit = async () => {
    if (app.exit === null) await app.raw('app.quit', { confirmed: true }).catch(() => undefined);
    for (let i = 0; i < 90 && app.exit === null; i++) await sleep(500);
    page.ws.close();
    if (app.exit === null) { proc.kill(); return 'killed'; }
    return app.exit;
  };
  return app;
}

/** Deletes the fake test keys of this data folder's scope only (done by the app). */
export function purgeKeys(dataDir) {
  return spawnSync(EXE, ['--purge-credentials', '--settings-dir', win32(`${dataDir}/settings`), '--log', win32(`${dataDir}/purge.log`)], {
    cwd: `${PREVIEW}/runtime/bin/64bit`, timeout: 60000,
  }).status;
}
