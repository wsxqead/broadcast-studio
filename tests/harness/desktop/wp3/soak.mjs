// WP3 leak and long-run test. Own data folder and own local MediaMTX servers (127.0.0.1) only.
// Usage: node soak.mjs <new workdir> <churn|hold|idle> [--minutes N] [--cycles N] [--targets 1..3]
//   churn: repeats create/record/stream/remove and samples after every cycle (leak check)
//   hold:  records and streams to N local targets for the whole time and samples every 30 s
//   idle:  nothing running, samples every 30 s (baseline)
// --vertical adds one 720x1280 channel to the first local server (hold mode).
// --complex adds more sources and filters. --dock opens a browser dock on a page served from this script.
// --separate-rec gives the recording its own encoder; --distinct gives every local target its own bitrate.
// GPU load is per engine (3D, video encode, copy, CUDA) for the app tree and, as group "gpu-all", the whole GPU.
// --rotate N splits the recording every N minutes and deletes the finished files, so a long run fits the disk.
// Stops at --minutes or --cycles, when a file named STOP appears in the workdir, or when a resource limit is hit.
// Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { launch, startServer, sleep, purgeKeys } from '../wp1/app.mjs';
import { sample } from './sample.mjs';

const [workArg, mode, ...rest] = process.argv.slice(2);
if (!workArg || !['churn', 'hold', 'idle'].includes(mode)) throw new Error('usage: soak.mjs <workdir> <churn|hold|idle> [--minutes N] [--cycles N] [--targets N]');
const opt = (name, fallback) => (rest.includes(`--${name}`) ? Number(rest[rest.indexOf(`--${name}`) + 1]) : fallback);
const minutes = opt('minutes', 10);
const maxCycles = opt('cycles', 100000);
const targets = Math.min(3, Math.max(1, opt('targets', mode === 'hold' ? 3 : 1)));
// Parts of a churn cycle, to narrow a leak down: scene,media,image,filter,browser,record,stream
const parts = new Set((rest.includes('--parts') ? rest[rest.indexOf('--parts') + 1] : 'scene,media,image,filter,browser,record,stream').split(','));
const work = workArg.replaceAll('\\', '/');
const data = `${work}/data`;
if (existsSync(data)) throw new Error(`${work} has been used: give a new folder`);
mkdirSync(`${work}/media`, { recursive: true });
const csv = `${work}/samples.csv`;
// Which build ran: written first, so an aborted run still says what it was.
const build = Object.fromEntries(['bin/64bit/broadcast-studio-desktop.exe', 'bin/64bit/obs.dll', 'core/obs-outputs/obs-outputs.dll'].map((f) => [f.split('/').at(-1), createHash('sha256').update(readFileSync(`${process.env.BS_PREVIEW}/runtime/${f}`)).digest('hex').slice(0, 16)]));
writeFileSync(`${work}/build.json`, JSON.stringify({ startedAt: new Date().toISOString(), mode, args: rest, build }, null, 1));
let reconnects = 0;
let quit = null;
const log = (text) => {
  console.log(text);
  appendFileSync(`${work}/soak.log`, `${new Date().toISOString()} ${text}\n`);
};
const ff = (...args) => {
  const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', ...args]);
  if (p.status !== 0) throw new Error(`ffmpeg: ${p.stderr}`);
};
ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', `${work}/media/clip.mp4`);
ff('-f', 'lavfi', '-i', 'color=red:s=640x360', '-frames:v', '1', `${work}/media/still.png`);
writeFileSync(`${work}/media/page.html`, '<body style="margin:0;background:#000"><canvas id=c width=640 height=360></canvas><script>const x=c.getContext("2d");let n=0;(function f(){x.fillStyle=`hsl(${n++%360},80%,50%)`;x.fillRect(n%600,100,40,160);requestAnimationFrame(f)})()</script>');

const KEYS = ['procs', 'privateMb', 'handles', 'threads', 'gpuMb', 'gpuUtil', 'gpu3d', 'gpuEnc', 'gpuCopy', 'gpuCuda', 'gpuDedMb'];
const rows = [];
let start = 0;
let last = null;
const record = (pid, cycle, extra = {}) => {
  const groups = sample(pid);
  const at = (Date.now() - start) / 1000;
  const whole = { 'gpu-all': { ...Object.fromEntries(KEYS.map((k) => [k, 0])), cpu: 0, ...groups.allGpu } };
  for (const [group, g] of [...Object.entries(groups), ...Object.entries(whole)]) {
    const prev = last?.groups[group];
    const cpuPct = prev ? Math.max(0, (100 * (g.cpu - prev.cpu)) / Math.max(1, at - last.at) / Number(process.env.NUMBER_OF_PROCESSORS)) : 0;
    rows.push({ cycle, at, group, ...g, cpuPct, ...extra });
    if (!existsSync(csv)) writeFileSync(csv, `cycle,seconds,group,${KEYS.join(',')},cpuPct,fps,dropped,lagged,skipped,frames\n`);
    appendFileSync(csv, `${cycle},${at.toFixed(0)},${group},${KEYS.map((k) => g[k].toFixed(0)).join(',')},${cpuPct.toFixed(1)},${extra.fps ?? ''},${extra.dropped ?? ''},${extra.lagged ?? ''},${extra.skipped ?? ''},${extra.frames ?? ''}\n`);
  }
  last = { at, groups };
  return groups;
};

const servers = [];
let dockServer;
let app;
let failures = 0;
let reason = 'time';
try {
  for (let i = 0; i < targets; i++) servers.push(startServer(i));
  await sleep(1500);
  app = await launch(data);
  const types = (await app.req('source.types')).types;
  const typeOf = (category) => types.find((t) => t.category === category)?.id;
  const outputs = (await app.req('output.list')).outputs.filter((o) => /^Local [ABC]/.test(o.name)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, targets);
  if (outputs.length !== targets) throw new Error(`local outputs: ${outputs.length}`);
  if (rest.includes('--vertical')) {
    const profileId = (await app.req('config.list')).activeProfileId;
    const made = await app.req('config.create', { kind: 'streamPreset', addToProfileId: profileId, data: { name: 'soak-tall', service: { adapter: 'custom-rtmp', settings: { server: 'rtmp://127.0.0.1:1935/live' } }, video: { canvas: 'vertical', width: 720, height: 1280, bitrateKbps: 3000 } } });
    await app.req('secret.set', { presetId: made.id, value: 'tall' });
    outputs.push({ id: made.id });
  }
  // The engine's frame counters (rendered late, skipped by encoders) arrive as events.
  await app.evaluate(`window.chrome.webview.addEventListener('message', (e) => { if (e.data?.event === 'engine.stats') window.__stats = e.data; })`);
  const engineStats = async () => {
    const m = await app.evaluate('window.__stats ?? null');
    return m ? (m.data ?? m.params ?? m.payload ?? m) : {};
  };
  const base = (await app.req('scene.list')).scenes[0].id;
  if (rest.includes('--distinct')) {
    for (const [i, o] of outputs.entries()) {
      if (/soak-tall/.test(o.name ?? '')) continue;
      const doc = (await app.req('config.list')).items.streamPreset.find((d) => d.id === o.id);
      if (doc) await app.req('config.update', { kind: 'streamPreset', id: o.id, data: { video: { bitrateKbps: 6000 - 500 * i } } });
    }
  }
  if (rest.includes('--separate-rec')) {
    const id = (await app.req('config.list')).items.recordingPreset[0].id;
    await app.req('config.update', { kind: 'recordingPreset', id, data: { separateEncoder: true } });
  }
  if (rest.includes('--dock')) {
    dockServer = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(readFileSync(`${work}/media/page.html`)));
    await new Promise((r) => dockServer.listen(0, '127.0.0.1', r));
    await app.req('dock.create', { name: 'soak', url: `http://127.0.0.1:${dockServer.address().port}/` });
  }
  if (rest.includes('--rotate')) { // recording.split is refused unless the preset allows splitting
    const id = (await app.req('config.list')).items.recordingPreset[0].id;
    await app.req('config.update', { kind: 'recordingPreset', id, data: { split: { enabled: true } } });
  }
  // --video '{"encoder":"x264"}' gives the recording its own encoder with these settings.
  if (rest.includes('--video')) {
    const id = (await app.req('config.list')).items.recordingPreset[0].id;
    await app.req('config.update', { kind: 'recordingPreset', id, data: { encoderMode: 'own', video: JSON.parse(rest[rest.indexOf('--video') + 1]) } });
  }
  const list = async () => app.req('output.list');
  const waitFor = async (pred, tries = 60) => {
    for (let i = 0; i < tries; i++) {
      if (await pred()) return true;
      await sleep(250);
    }
    return false;
  };
  const fail = (text) => {
    failures++;
    log(`FAIL ${text}`);
  };
  const addSources = async (sceneId) => {
    const specs = [
      ['media', { local_file: `${work}/media/clip.mp4`, looping: true }],
      ['image', { file: `${work}/media/still.png` }],
      ['browser', { is_local_file: true, local_file: `${work}/media/page.html`, width: 640, height: 360 }],
    ];
    if (rest.includes('--complex')) {
      specs.push(
        ['media', { local_file: `${work}/media/clip.mp4`, looping: true }],
        ['image', { file: `${work}/media/still.png` }],
        ['color', { width: 800, height: 200, color: 0x80ff8800 }],
        ['text', { text: 'WP3 부하 시험 0123456789' }],
      );
    }
    for (const [category, settings] of specs) {
      const type = typeOf(category);
      if (!type || !parts.has(category)) continue;
      const made = await app.req('source.create', { sceneId, type, name: `${category}-${Date.now()}`, settings });
      if (category === 'image' && parts.has('filter')) {
        const sourceId = made.sourceId ?? (await app.req('source.list', { sceneId })).items.find((i) => i.itemId === made.itemId).sourceId;
        await app.req('filter.add', { sourceId, type: 'color_filter_v2', name: 'c' });
      }
    }
  };
  const startOutputs = async () => {
    const rec = parts.has('record') ? await app.req('recording.start') : {};
    const streams = parts.has('stream') ? outputs : [];
    for (const o of streams) await app.req('output.start', { id: o.id });
    const ok = await waitFor(async () => {
      const l = await list();
      return (!rec.path || l.recording.state === 'Streaming') && streams.every((o) => l.outputs.find((x) => x.id === o.id).state === 'Streaming');
    });
    if (!ok) fail('outputs did not start');
    return rec.path;
  };
  const stopOutputs = async () => {
    if (parts.has('stream')) for (const o of outputs) await app.req('output.stop', { id: o.id });
    if (parts.has('record')) await app.req('recording.stop');
    const ok = await waitFor(async () => {
      const l = await list();
      return l.recording.state === 'Idle' && outputs.every((o) => l.outputs.find((x) => x.id === o.id).state === 'Idle');
    }, 120);
    if (!ok) fail('outputs did not stop');
  };
  const limit = () => {
    if (existsSync(`${work}/STOP`)) return 'STOP file';
    const disk = statfsSync(work);
    if (disk.bavail * disk.bsize < 5 * 2 ** 30) return 'less than 5 GB free';
    const host = last?.groups.host;
    if (host && host.privateMb > 6000) {
      failures++;
      return 'host above 6 GB';
    }
    if (app.exit !== null) {
      failures++;
      return `app exited ${app.exit}`;
    }
    if (failures >= 3) return 'three failures';
    return null;
  };

  start = Date.now();
  const deadline = start + minutes * 60000;
  let recording;
  if (mode === 'hold') {
    await addSources(base);
    recording = await startOutputs();
  }
  const rotate = opt('rotate', 0) * 60000;
  let rotated = Date.now();
  let splits = 0;
  let cycle = 0;
  record(app.pid, cycle);
  while (Date.now() < deadline && cycle < maxCycles) {
    const stop = limit();
    if (stop) {
      reason = stop;
      break;
    }
    cycle++;
    try {
      if (mode === 'churn') {
        let sceneId = base;
        if (parts.has('scene')) {
          const made = await app.req('scene.create', { name: `soak-${cycle}` });
          sceneId = made.sceneId ?? (await app.req('scene.list')).scenes.find((s) => s.name === `soak-${cycle}`).id;
          await app.req('scene.select', { sceneId });
          await addSources(sceneId);
        }
        const file = await startOutputs();
        await sleep(3000);
        await stopOutputs();
        if (file) rmSync(file, { force: true });
        if (sceneId !== base) {
          await app.req('scene.select', { sceneId: base });
          await app.req('scene.remove', { sceneId });
        }
        await sleep(2000);
        record(app.pid, cycle);
      } else {
        await sleep(30000);
        const l = mode === 'hold' ? await list() : null;
        const live = l ? l.outputs.filter((o) => outputs.some((x) => x.id === o.id)) : [];
        reconnects = Math.max(reconnects, live.reduce((n, o) => n + (o.reconnects ?? 0), 0));
        if (live.some((o) => o.state !== 'Streaming')) fail(`an output is ${live.map((o) => o.state)}`);
        const s = await engineStats();
        if (rotate && recording && Date.now() - rotated >= rotate) {
          rotated = Date.now();
          await app.req('recording.split');
          await sleep(5000);
          const folder = recording.replaceAll('\\', '/').replace(/\/[^/]*$/, '');
          const files = readdirSync(folder).filter((f) => /\.(mkv|mp4|mov)$/.test(f)).map((f) => ({ f, at: statSync(`${folder}/${f}`).mtimeMs, size: statSync(`${folder}/${f}`).size })).sort((a, b) => b.at - a.at);
          if (files.length < 2) fail('the recording was not split');
          for (const old of files.slice(1)) {
            if (old.size < 1 << 20) fail(`a finished recording is only ${old.size} bytes`);
            rmSync(`${folder}/${old.f}`, { force: true });
          }
          log(`split ${++splits}: kept ${files[0].f}, removed ${files.length - 1} (${files[1]?.size ?? 0} bytes)`);
        }
        record(app.pid, cycle, { fps: s.activeFps?.toFixed?.(1), dropped: live.reduce((n, o) => n + (o.droppedFrames ?? 0), 0), lagged: s.laggedFrames, skipped: s.skippedFrames, frames: s.totalFrames });
      }
    } catch (e) {
      fail(`cycle ${cycle}: ${e.message.slice(0, 300)}`);
      await sleep(3000);
    }
    if (cycle % 5 === 0) log(`cycle ${cycle} host ${last.groups.host?.privateMb.toFixed(0)} MB, ${last.groups.host?.handles} handles`);
  }
  if (cycle >= maxCycles) reason = 'cycles';
  if (mode === 'hold') await stopOutputs().catch((e) => fail(e.message));
} catch (e) {
  failures++;
  reason = 'error';
  log(`FAIL run: ${e.stack ?? e}`);
} finally {
  if (app) {
    const code = await app.quit();
    quit = code;
    log(`app quit: ${code}`);
    if (code !== 0) failures++;
  }
  for (const s of servers) s.kill();
  dockServer?.close();
  purgeKeys(data);
}

// Trend per group, without the warm-up (first fifth of the samples).
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const summary = { mode, targets, minutesAsked: minutes, secondsRun: Math.round((Date.now() - start) / 1000), stoppedBy: reason, failures, groups: {} };
for (const group of new Set(rows.map((r) => r.group))) {
  const all = rows.filter((r) => r.group === group);
  const used = all.slice(Math.ceil(all.length / 5));
  if (used.length < 4) continue;
  const out = {};
  const mx = used.reduce((s, r) => s + r.at, 0) / used.length;
  const fifth = Math.max(2, Math.floor(used.length / 5));
  for (const k of KEYS) {
    const my = used.reduce((s, r) => s + r[k], 0) / used.length;
    const perSecond = used.reduce((s, r) => s + (r.at - mx) * (r[k] - my), 0) / used.reduce((s, r) => s + (r.at - mx) ** 2, 0);
    out[k] = { early: Math.round(median(used.slice(0, fifth).map((r) => r[k]))), late: Math.round(median(used.slice(-fifth).map((r) => r[k]))), perHour: Math.round(perSecond * 3600) };
  }
  out.cpuPct = Number((used.reduce((s, r) => s + r.cpuPct, 0) / used.length).toFixed(1));
  summary.groups[group] = out;
}
const hostLog = existsSync(`${data}/logs/desktop.log`) ? readFileSync(`${data}/logs/desktop.log`, 'utf8') : '';
const counted = rows.filter((r) => r.frames !== undefined).at(-1);
if (counted) summary.engine = { frames: counted.frames, lagged: counted.lagged, skipped: counted.skipped, dropped: counted.dropped };
summary.cycles = Math.max(0, ...rows.map((r) => r.cycle));
summary.allocs = hostLog.match(/late bnum_allocs=\d+/g)?.at(-1) ?? 'not reported';
summary.build = build;
summary.endedAt = new Date().toISOString();
summary.reconnects = reconnects;
summary.quit = quit;
// Error and warning lines of the program's own log (the log itself stays in data/logs).
summary.logErrors = (hostLog.match(/^.*\b(error|ERROR)\b.*$/gm) ?? []).length;
summary.logWarnings = (hostLog.match(/^.*\b(warning|WARN)\b.*$/gm) ?? []).length;
writeFileSync(`${work}/summary.json`, JSON.stringify(summary, null, 1));
log(JSON.stringify(summary));
process.exit(failures ? 1 : 0);
