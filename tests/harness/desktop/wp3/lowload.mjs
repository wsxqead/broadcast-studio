// Load of the program while its window is shown, minimized and shown again (WP3 low-load work).
// Also checks that the audio meters update again, and reports how many level events arrive while minimized.
// Measured 2026-12-26: stopping preview, web view and meters while minimized saved nothing measurable (docs/45).
// Usage: node lowload.mjs <new workdir> [--seconds N]   Env: BS_PREVIEW, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';
import { sample } from './sample.mjs';

const [workArg, ...rest] = process.argv.slice(2);
const seconds = rest.includes('--seconds') ? Number(rest[rest.indexOf('--seconds') + 1]) : 60;
const work = workArg.replaceAll('\\', '/');
if (existsSync(`${work}/data`)) throw new Error(`${work} has been used: give a new folder`);
mkdirSync(`${work}/media`, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const clip = `${work}/media/clip.mp4`;
const made = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip]);
if (made.status !== 0) throw new Error(`ffmpeg: ${made.stderr}`);

// The main window of one process: minimize ("min"), restore ("show") or only look.
const WINDOW = `
import ctypes, sys, time
from ctypes import wintypes
u = ctypes.windll.user32
pid, act = int(sys.argv[1]), sys.argv[2]
found = []
@ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
def each(h, _):
    p = wintypes.DWORD(); u.GetWindowThreadProcessId(h, ctypes.byref(p))
    name = ctypes.create_unicode_buffer(64); u.GetClassNameW(h, name, 64)
    if p.value == pid and name.value == 'BroadcastStudioMainWindow': found.append(h)
    return True
u.EnumWindows(each, 0)
h = found[0]
if act == 'min': u.ShowWindow(h, 6)
if act == 'show': u.ShowWindow(h, 9)
time.sleep(0.5)
print(int(bool(u.IsIconic(h))))
`;
const window_ = (app, act) => spawnSync('py', ['-I', '-c', WINDOW, String(app.pid), act], { encoding: 'utf8' }).stdout.trim();

const GROUPS = ['host', 'webview', 'browser'];
const summary = { shown: [], minimized: [] };
const measure = async (app, phase) => {
  await sleep(10000); // settle
  const rows = [];
  let prev;
  const t0 = Date.now();
  while (Date.now() - t0 < seconds * 1000) {
    const groups = sample(app.pid);
    const at = (Date.now() - t0) / 1000;
    const all = Object.values(groups);
    const sum = (k) => all.reduce((n, g) => n + g[k], 0);
    if (prev) {
      const pct = (now, then) => (100 * (now - then)) / (at - prev.at) / Number(process.env.NUMBER_OF_PROCESSORS);
      const row = { cpuPct: pct(sum('cpu'), prev.cpu), privateMb: sum('privateMb'), gpuMb: sum('gpuMb'), gpu3d: sum('gpu3d') };
      for (const g of GROUPS) Object.assign(row, { [`${g}Cpu`]: pct(groups[g]?.cpu ?? 0, prev.groups[g]?.cpu ?? 0), [`${g}Mb`]: groups[g]?.privateMb ?? 0 });
      rows.push(row);
    }
    prev = { at, cpu: sum('cpu'), groups };
    await sleep(5000);
  }
  const mean = Object.fromEntries(Object.keys(rows[0]).map((k) => [k, Number((rows.reduce((n, r) => n + r[k], 0) / rows.length).toFixed(2))]));
  summary[phase].push(mean);
  console.log(`${phase} ${JSON.stringify(mean)}`);
};

let app;
try {
  app = await launch(`${work}/data`);
  const sceneId = (await app.req('scene.list')).scenes[0].id;
  const media = (await app.req('source.types')).types.find((t) => t.category === 'media').id;
  await app.req('source.create', { sceneId, type: media, name: 'lowload', settings: { local_file: clip, looping: true } });
  for (const c of (await app.req('audio.list')).channels.filter((x) => x.id.startsWith('global:'))) await app.req('audio.setMuted', { id: c.id, muted: true });
  await app.evaluate(`(window.__levels = 0, window.chrome.webview.addEventListener('message', (e) => { if (e.data?.event === 'audio.level') window.__levels++; }), 1)`);
  const levels = async (ms) => {
    const a = await app.evaluate('window.__levels');
    await sleep(ms);
    return (await app.evaluate('window.__levels')) - a;
  };
  let hiddenEvents = 0;
  for (let round = 0; round < 3; round++) {
    await measure(app, 'shown');
    check(`round ${round}: the window is minimized`, window_(app, 'min') === '1');
    await measure(app, 'minimized');
    hiddenEvents += await levels(2000);
    check(`round ${round}: the window is shown again`, window_(app, 'show') === '0');
    await sleep(1500);
    const n = await levels(2000);
    check(`round ${round}: audio meters update again`, n > 20, `${n} events in 2 s`);
  }
  summary.hiddenLevelEvents = hiddenEvents;
  console.log(`level events seen while minimized (3 x 2 s): ${hiddenEvents}`);
  for (const k of ['cpuPct', 'hostCpu', 'webviewCpu', 'browserCpu', 'privateMb', 'webviewMb', 'gpuMb', 'gpu3d']) {
    const avg = (p) => (summary[p].reduce((n, r) => n + r[k], 0) / summary[p].length).toFixed(2);
    console.log(`MEAN ${k}: shown ${avg('shown')} minimized ${avg('minimized')}`);
  }
} catch (e) {
  fail++;
  console.log(`FAIL run: ${e.stack ?? e}`);
} finally {
  if (app) {
    check('the program exits normally', (await app.quit()) === 0);
    purgeKeys(`${work}/data`);
  }
  writeFileSync(`${work}/summary.json`, JSON.stringify(summary, null, 1));
}
console.log(`LOWLOAD passed=${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
