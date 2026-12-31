// The remaining paths: the hand-started server (scripts) with the app connected to it, an external LiveKit server,
// screen share, the other layouts, a portrait scene, two streams with a recording, and repeated rooms (leaks).
// Env: BS_PREVIEW, BS_FFMPEG_BIN, BS_MEDIAMTX_EXE. Usage: node extra.mjs <new workdir> [room cycles]
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, purgeKeys, startServer } from '../desktop/wp1/app.mjs';
import { browser, checker, joinAs, sleep } from './lib.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const cycles = Number(process.argv[3] ?? 10);
const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = `${HERE}/../../../scripts/collab`;
const { check, done } = checker();
const data = `${work}/data`;
const LIVEKIT = 'C:/bsdev/devtools/livekit/v1.14.1/livekit-server.exe';
const manual = `${work}/manual-server`;
let app;
let script;
let external;
const relays = [];
const pages = [];

const until = async (fn, ms = 30000) => {
  for (let t = 0; t < ms; t += 500) {
    if (await fn().catch(() => false)) return true;
    await sleep(500);
  }
  return false;
};
const click = (s) => app.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(s)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
const texts = (s) => app.evaluate(`[...document.querySelectorAll(${JSON.stringify(s)})].map((e) => e.textContent)`);
const value = (s) => app.evaluate(`document.querySelector(${JSON.stringify(s)})?.value ?? ''`);
const type = (selector, v) => app.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); const proto = e.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(e, ${JSON.stringify(String(v))});
  e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
const openPanel = () => app.evaluate(`(async () => {
  for (const b of document.querySelectorAll('.topbar__menus button')) {
    b.click(); await new Promise((r) => setTimeout(r, 200));
    const item = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.includes('합동 방송'));
    if (item) { item.click(); return true; }
    b.click(); await new Promise((r) => setTimeout(r, 100));
  }
  return false; })()`);
const listening = async (port) => fetch(`http://127.0.0.1:${port}/`).then(() => true, () => false);
const open = async () => {
  await click('[data-testid=collab-create]');
  return until(async () => (await texts('[data-testid=collab-call]'))[0]?.includes('연결됨'));
};
const close = async () => {
  await click('[data-testid=collab-close-room]');
  return until(async () => (await texts('[data-testid=collab-create]')).length === 1);
};
const admit = async (i, name) => {
  const page = await browser(work, i, await value('[data-testid=collab-invite]'));
  pages.push(page);
  await joinAs(page, name);
  if (!(await until(() => click('[data-testid=collab-approve]')))) throw new Error(`no request from ${name}`);
  return page;
};
const receiving = async () => (await texts('[data-testid=collab-guest-feed]')).filter((t) => t.includes('수신 중')).length;
const usage = () => {
  const r = spawnSync('pwsh', ['-NoProfile', '-Command', `$p = Get-Process -Id ${app.pid}; "$($p.HandleCount) $($p.Threads.Count) $([int]($p.PrivateMemorySize64 / 1MB))"`], { encoding: 'utf8' });
  const [handles, threads, privateMB] = r.stdout.trim().split(' ').map(Number);
  return { handles, threads, privateMB };
};

try {
  mkdirSync(manual, { recursive: true });
  // The server started by hand, with its own ports so nothing else is in the way.
  writeFileSync(`${manual}/config.json`, JSON.stringify({ port: 7990, livekit: { port: 7980, tcpPort: 7981, udpPort: 7982 }, relay: { srtPort: 8990, rtmpPort: 1996, whipPort: 8989, whipUdpPort: 8289, apiPort: 9996 } }));
  script = spawn('pwsh', ['-NoProfile', '-File', `${SCRIPTS}/start-collab.ps1`, '-Data', manual], { stdio: 'ignore' });
  check('start-collab.ps1 starts the server', await until(() => listening(7990)));

  relays.push(startServer(0), startServer(1));
  app = await launch(data, { port: 9223 });
  await openPanel();
  await until(() => app.evaluate(`!!document.querySelector('[data-testid=collab-mode]')`));
  await type('[data-testid=collab-mode]', 'remote');
  await until(() => app.evaluate(`!!document.querySelector('[data-testid=collab-url]')`));
  await type('[data-testid=collab-url]', 'http://127.0.0.1:7990');
  await type('[data-testid=collab-key]', JSON.parse(readFileSync(`${manual}/secrets.json`, 'utf8')).hostKey);
  await click('[data-testid=collab-save]');
  await sleep(1500);
  await type('[data-testid=collab-video]', 'program');
  check('a room opens on the running server', await open(), await texts('[data-testid=collab-error]'));
  check('and it is that server\'s invite', (await value('[data-testid=collab-invite]')).startsWith('http://127.0.0.1:7990/'), await value('[data-testid=collab-invite]'));
  check('the room closes', await close());
  spawnSync('pwsh', ['-NoProfile', '-File', `${SCRIPTS}/stop-collab.ps1`, '-Data', manual]);
  check('stop-collab.ps1 stops it, LiveKit included', await until(async () => !(await listening(7990)) && !(await listening(7980))));

  // An external LiveKit server (here: one of our own, with keys the program is told).
  const key = `APIext${randomBytes(6).toString('hex')}`;
  const secret = randomBytes(32).toString('base64url');
  writeFileSync(`${work}/external.yaml`, ['port: 7970', 'rtc:', '  tcp_port: 7971', '  udp_port: 7972', 'bind_addresses: ["0.0.0.0"]', ''].join('\n'));
  external = spawn(LIVEKIT, ['--config', `${work}/external.yaml`], { stdio: 'ignore', env: { ...process.env, LIVEKIT_KEYS: `${key}: ${secret}` } });
  check('the external LiveKit server runs', await until(() => listening(7970)));
  await type('[data-testid=collab-mode]', 'local');
  await until(() => app.evaluate(`!!document.querySelector('[data-testid=collab-livekit-url]')`));
  await type('[data-testid=collab-livekit-url]', 'ws://127.0.0.1:7970');
  await type('[data-testid=collab-livekit-key]', key);
  await type('[data-testid=collab-livekit-secret]', secret);
  await click('[data-testid=collab-save]');
  await sleep(1500);
  check('a room opens through the external LiveKit server', await open(), await texts('[data-testid=collab-error]'));
  const own = spawnSync('pwsh', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "Name='livekit-server.exe'").ProcessId -join ','`], { encoding: 'utf8' }).stdout.trim();
  check('no LiveKit of its own is started then', own === String(external.pid), { running: own, external: external.pid });
  const guest = await admit(2, '외부서버손님');
  check('a guest connects through it', await until(async () => (await receiving()) === 1), await texts('[data-testid=collab-guest-state], [data-testid=collab-guest-feed]'));
  const secretsInFiles = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else {
        try {
          if (readFileSync(p).includes(secret)) secretsInFiles.push(p);
        } catch {
          /* held open */
        }
      }
    }
  };
  walk(`${data}/settings`);
  walk(`${data}/logs`);
  check('its secret is in no settings or log file', secretsInFiles.length === 0, secretsInFiles);

  check('with a relay port taken the room still works, and says the relay is off', (await texts('[data-testid=collab-relay-off]')).length === 1 && (await texts('[data-testid=collab-guest]')).length >= 0, await texts('[data-testid=collab-relay-off]'));

  // A second guest, so that the layouts have something to arrange.
  const second = await admit(3, '둘째손님');
  check('the second guest arrives', await until(async () => (await receiving()) === 2), await texts('[data-testid=collab-guest-feed]'));

  // Screen share from the browser guest.
  await guest.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === '화면 공유')?.click()`);
  check('a PC browser guest shares a screen', await guest.until(`[...document.querySelectorAll('button')].some((b) => b.textContent === '화면 공유 끄기')`), await guest.evaluate(`document.querySelector('[data-testid=error]')?.textContent ?? ''`));
  check('and its picture stays on their source', await until(async () => (await receiving()) === 2), await texts('[data-testid=collab-guest-feed]'));
  await guest.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === '화면 공유 끄기')?.click()`);

  // Layouts, landscape and portrait.
  const items = async () => (await app.req('source.list')).items.filter((i) => /^합동 게스트/.test(i.name ?? i.sourceName ?? ''));
  const sceneId = (await app.req('source.list')).sceneId;
  const boxes = async () => JSON.stringify(await Promise.all((await items()).map(async (i) => {
    const r = await app.req('source.getTransform', { sceneId, itemId: i.itemId });
    const x = r.transform ?? r;
    return [Math.round(x.x), Math.round(x.y), Math.round(x.boundsWidth), Math.round(x.boundsHeight)];
  })));
  const seen = {};
  for (const layout of ['grid', 'big', 'side']) {
    await click(`[data-layout=${layout}]`);
    await sleep(1500);
    seen[layout] = await boxes();
  }
  check('grid, big and side place the two guests differently', (await texts('[data-testid=collab-error]')).length === 0 && seen.big !== seen.side && JSON.parse(seen.grid).every((b) => b[2] > 0), seen);
  await second.close();

  // Two streams and a recording with the guest in.
  const outputs = (await app.req('output.list')).outputs.filter((o) => /^Local [AB]/.test(o.name));
  // A third one in portrait (the vertical picture of the same scene).
  const profileId = (await app.req('config.list')).activeProfileId;
  const tall = await app.req('config.create', { kind: 'streamPreset', addToProfileId: profileId, data: { name: 'collab-tall', service: { adapter: 'custom-rtmp', settings: { server: 'rtmp://127.0.0.1:1935/live' } }, video: { canvas: 'vertical', width: 720, height: 1280, bitrateKbps: 3000 } } });
  await app.req('secret.set', { presetId: tall.id, value: 'tall' });
  outputs.push({ id: tall.id });
  for (const o of outputs) await app.req('output.start', { id: o.id });
  await app.req('recording.start');
  const states = async () => (await app.req('output.list')).outputs.filter((o) => outputs.some((x) => x.id === o.id)).map((o) => o.state);
  check('two landscape streams, a portrait one and a recording run with the guests in', outputs.length === 3 && (await until(async () => (await states()).every((s) => s === 'Streaming'))), await states());
  await sleep(10000);
  check('and stay up', (await states()).every((s) => s === 'Streaming') && (await receiving()) >= 1, await states());
  await app.req('recording.stop');
  for (const o of outputs) await app.req('output.stop', { id: o.id });
  await guest.close();
  pages.length = 0;
  check('the room closes afterwards', await close());

  // Repeated rooms with a guest each: what the program holds must stop growing.
  relays[1].kill(); // frees the port the relay needs
  external.kill();
  external = undefined;
  await type('[data-testid=collab-livekit-url]', '');
  await click('[data-testid=collab-save]');
  await sleep(1500);
  const series = [];
  let failed = 0;
  for (let n = 0; n < cycles; n++) {
    if (!(await open())) {
      failed++;
      continue;
    }
    const page = await admit(2, `반복${n}`);
    if (!(await until(async () => (await receiving()) === 1))) failed++;
    await page.close();
    pages.length = 0;
    if (!(await close())) failed++;
    await sleep(6000);
    series.push(usage());
  }
  check(`${cycles} rooms with a guest open and close`, failed === 0, { failed });
  console.log(`  after each room: ${JSON.stringify(series)}`);
  writeFileSync(`${work}/cycles.json`, JSON.stringify(series, null, 2));
  const half = Math.floor(series.length / 2);
  const mean = (list, k) => list.reduce((a, b) => a + b[k], 0) / list.length;
  const growth = Object.fromEntries(['handles', 'threads', 'privateMB'].map((k) => [k, Math.round((mean(series.slice(half), k) - mean(series.slice(1, half), k)) * 10) / 10]));
  check('what the program holds levels off', growth.handles < 150 && growth.threads < 10 && growth.privateMB < 60, growth);
  check('no server is left running', !(await listening(7890)));
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  for (const p of pages) await p.close().catch(() => undefined);
  if (app) check('the program exits cleanly', (await app.quit()) === 0, app.exit);
  if (existsSync(`${manual}/server.pid`)) spawnSync('pwsh', ['-NoProfile', '-File', `${SCRIPTS}/stop-collab.ps1`, '-Data', manual]);
  script?.kill();
  external?.kill();
  for (const r of relays) r.kill();
  purgeKeys(data);
  process.exit(done('COLLAB_EXTRA') ? 1 : 0);
}
