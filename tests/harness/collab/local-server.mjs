// The local server's life: nothing runs for ordinary use, creating a room starts it, closing the room or the
// program (also by a crash) ends it. Env: BS_PREVIEW, BS_FFMPEG_BIN. Usage: node local-server.mjs <new workdir>
import { spawnSync } from 'node:child_process';
import { launch, purgeKeys } from '../desktop/wp1/app.mjs';
import { browser, checker, joinAs, sleep } from './lib.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const { check, done } = checker();
const data = `${work}/data`;
const pages = [];
let app;

/** Programs started (directly or through the server) by one process of ours. */
function children(pid) {
  const script = `$all = Get-CimInstance Win32_Process; $ids = @(${pid}); $out = @()
    for ($i = 0; $i -lt 4; $i++) { $next = @($all | Where-Object { $ids -contains $_.ParentProcessId -and $_.Name -in 'node.exe','livekit-server.exe','mediamtx.exe' }); $out += $next; $ids = @($next.ProcessId) + @(${pid}) }
    ($out | Sort-Object ProcessId -Unique | ForEach-Object { "$($_.ProcessId):$($_.Name)" }) -join ','`;
  const r = spawnSync('pwsh', ['-NoProfile', '-Command', script], { encoding: 'utf8' });
  return r.stdout.trim().split(',').filter(Boolean);
}
const alive = (list) => list.filter((entry) => {
  try {
    process.kill(Number(entry.split(':')[0]), 0);
    return true;
  } catch {
    return false;
  }
});
const until = async (fn, ms = 30000) => {
  for (let t = 0; t < ms; t += 500) {
    if (await fn().catch(() => false)) return true;
    await sleep(500);
  }
  return false;
};
const click = (selector) => app.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.click(); return true; })()`);
const text = (selector) => app.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
const value = (selector) => app.evaluate(`document.querySelector(${JSON.stringify(selector)})?.value ?? ''`);
const openPanel = () => app.evaluate(`(async () => {
  for (const b of document.querySelectorAll('.topbar__menus button')) {
    b.click(); await new Promise((r) => setTimeout(r, 200));
    const item = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.includes('합동 방송'));
    if (item) { item.click(); return true; }
    b.click(); await new Promise((r) => setTimeout(r, 100));
  }
  return false; })()`);

async function createRoom() {
  await until(async () => (await click('[data-testid=collab-create]:not([disabled])')) === true);
  return until(async () => (await value('[data-testid=collab-invite]')).includes('/join#') && (await text('[data-testid=collab-call]')).includes('연결됨'));
}

try {
  app = await launch(data, { port: 9223 });
  await sleep(3000);
  check('an ordinary start runs no server', children(app.pid).length === 0, children(app.pid));
  await openPanel();
  await sleep(2000);
  const config = await app.req('collab.get');
  check('local is the default and needs no key', config.mode === 'local' && config.hasKey && config.bundled && !config.running, config);
  check('opening the panel starts nothing', children(app.pid).length === 0);

  check('creating a room starts the server and joins the call', await createRoom(), await text('[data-testid=collab-error]'));
  const running = children(app.pid);
  check('the server, LiveKit and the relay run', ['node.exe', 'livekit-server.exe', 'mediamtx.exe'].every((n) => running.some((e) => e.endsWith(n))), running);
  const guest = await browser(work, 0, await value('[data-testid=collab-invite]'));
  pages.push(guest);
  await joinAs(guest, '손님');
  check('a guest reaches the local server', await until(() => click('[data-testid=collab-approve]')));
  check('and connects', await guest.until(`document.querySelector('[data-testid=state]')?.textContent === '연결됨'`, 20000));

  await click('[data-testid=collab-close-room]');
  check('closing the room ends the server and its programs', await until(async () => alive(running).length === 0, 15000), alive(running));
  check('the panel says the room is gone', await until(async () => (await text('[data-testid=collab-create]')).length > 0));

  check('a second room starts it again', await createRoom(), await text('[data-testid=collab-error]'));
  const again = children(app.pid);
  await app.quit();
  check('quitting the program ends the server', again.length >= 3 && (await until(async () => alive(again).length === 0, 10000)), alive(again));

  app = await launch(data, { port: 9223 });
  await openPanel();
  check('after a restart a room can be made', await createRoom(), await text('[data-testid=collab-error]'));
  const third = children(app.pid);
  app.proc.kill(); // our own test instance, as a crash would end it
  check('a program that dies takes the server with it', third.length >= 3 && (await until(async () => alive(third).length === 0, 10000)), alive(third));
  app = null;
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  for (const p of pages) await p.close().catch(() => undefined);
  if (app) await app.quit();
  purgeKeys(data);
  process.exit(done('COLLAB_LOCAL') ? 1 : 0);
}
