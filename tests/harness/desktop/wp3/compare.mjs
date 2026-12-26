// WP3 comparison with OBS 33.0.3 under the same settings: 1920x1080 60 fps, NVENC H.264 CBR 6000 (p5, hq, qres,
// 2 B-frames), AAC 160, one local RTMP stream plus MKV recording of the same encoder, a looping 720p clip and an
// image with a colour filter. Runs one program at a time, alternating, and samples each process tree.
// Usage: node compare.mjs <new workdir> <obs rundir> [--minutes N] [--rounds N] [--complex] [--browser] [--programs a,b]
//   programs: onframe, obs
//   --browser adds the same local animated page as a browser source to both programs.
//   --complex adds a second clip and image (with filter), a colour source and a text source to both programs.
// GPU engines are recorded one by one (3D, video encode, copy, CUDA), for the program and for the whole GPU.
// The OBS run directory must have no config folder; the one made here is removed afterwards.
// Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { launch, startServer, sleep, purgeKeys } from '../wp1/app.mjs';
import { sample } from './sample.mjs';

const [workArg, obsArg, ...rest] = process.argv.slice(2);
const opt = (name, fallback) => (rest.includes(`--${name}`) ? Number(rest[rest.indexOf(`--${name}`) + 1]) : fallback);
const minutes = opt('minutes', 5);
const rounds = opt('rounds', 2);
const complex = rest.includes('--complex');
const browser = rest.includes('--browser');
const programs = (rest.includes('--programs') ? rest[rest.indexOf('--programs') + 1] : 'onframe,obs').split(',');
const KEYS = ['privateMb', 'handles', 'threads', 'gpuMb', 'gpuUtil', 'gpu3d', 'gpuEnc', 'gpuCopy', 'gpuCuda'];
const text = 'WP3 부하 시험 0123456789';
const work = workArg.replaceAll('\\', '/');
const obsDir = obsArg.replaceAll('\\', '/');
if (existsSync(`${obsDir}/config`)) throw new Error(`${obsDir}/config already exists: not touching it`);
if (existsSync(`${work}/samples.csv`)) throw new Error(`${work} has been used: give a new folder`);
mkdirSync(`${work}/media`, { recursive: true });
const ff = (...args) => {
  const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', ...args]);
  if (p.status !== 0) throw new Error(`ffmpeg: ${p.stderr}`);
};
const clip = `${work}/media/clip.mp4`;
const still = `${work}/media/still.png`;
ff('-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '10', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip);
ff('-f', 'lavfi', '-i', 'color=red:s=640x360', '-frames:v', '1', still);
const page = `${work}/media/page.html`;
writeFileSync(page, '<body style="margin:0;background:#000"><canvas id=c width=640 height=360></canvas><script>const x=c.getContext("2d");let n=0;(function f(){x.fillStyle=`hsl(${n++%360},80%,50%)`;x.fillRect(n%600,100,40,160);requestAnimationFrame(f)})()</script>');
const csv = `${work}/samples.csv`;
writeFileSync(csv, `program,round,seconds,group,${KEYS.join(',')},cpuPct\n`);
const log = (t) => {
  console.log(t);
  appendFileSync(`${work}/compare.log`, `${new Date().toISOString()} ${t}\n`);
};

/** Samples the whole tree for the measuring time, after a settling minute. */
const measure = async (program, round, pid, alive) => {
  await sleep(30000);
  const t0 = Date.now();
  const rows = [];
  let prev;
  while (Date.now() - t0 < minutes * 60000 && alive()) {
    const groups = sample(pid);
    const at = (Date.now() - t0) / 1000;
    const total = Object.fromEntries([...KEYS, 'cpu'].map((k) => [k, 0]));
    const write = (group, g, cpu = '') => appendFileSync(csv, `${program},${round},${at.toFixed(0)},${group},${KEYS.map((k) => (g[k] ?? 0).toFixed(k.startsWith('gpu') ? 1 : 0)).join(',')},${cpu}\n`);
    for (const [group, g] of Object.entries(groups)) {
      for (const k of Object.keys(total)) total[k] += g[k];
      write(group, g);
    }
    write('gpu-all', groups.allGpu);
    if (prev) {
      const cpuPct = (100 * (total.cpu - prev.cpu)) / (at - prev.at) / Number(process.env.NUMBER_OF_PROCESSORS);
      rows.push({ ...total, cpuPct, groups, all: groups.allGpu });
      write('total', total, cpuPct.toFixed(2));
    }
    prev = { at, cpu: total.cpu };
    await sleep(8000);
  }
  const mean = (pick) => Number((rows.reduce((s, r) => s + (pick(r) ?? 0), 0) / rows.length).toFixed(1));
  const out = { samples: rows.length, cpuPct: mean((r) => r.cpuPct) };
  for (const k of KEYS) out[k] = mean((r) => r[k]);
  out.wholeGpu = Object.fromEntries(['gpu3d', 'gpuEnc', 'gpuCopy', 'gpuCuda', 'gpuMb'].map((k) => [k, mean((r) => r.all[k])]));
  out.byGroup = Object.fromEntries(['host', 'webview', 'browser', 'other'].map((g) => [g, Object.fromEntries(['privateMb', 'gpuMb', 'gpuUtil'].map((k) => [k, mean((r) => r.groups[g]?.[k])]))]));
  return out;
};
/** libobs prints these counts when an output stops. */
const frameLines = (text) => text.split(/\r?\n/).filter((l) => /lagged frames|skipped frames|dropped frames|Total frames output|frames dropped/i.test(l)).map((l) => l.replace(/^.*?(?=Output|Video|video|Number|number)/, '').trim()).slice(-8);

const onframe = async (round, program) => {
  const data = `${work}/${program}-${round}`;
  const app = await launch(data);
  let out;
  try {
    const base = (await app.req('scene.list')).scenes.map((s) => s.id);
    const made = await app.req('scene.create', { name: 'compare' });
    const sceneId = made.sceneId ?? (await app.req('scene.list')).scenes.find((s) => s.name === 'compare').id;
    await app.req('scene.select', { sceneId });
    for (const id of base) await app.req('scene.remove', { sceneId: id });
    const types = (await app.req('source.types')).types;
    let names = 0;
    const add = async (category, settings) => {
      const r = await app.req('source.create', { sceneId, type: types.find((t) => t.category === category).id, name: `${category}-${names++}`, settings });
      return r.sourceId ?? (await app.req('source.list', { sceneId })).items.find((i) => i.itemId === r.itemId).sourceId;
    };
    await add('media', { local_file: clip, looping: true });
    const image = await add('image', { file: still });
    await app.req('filter.add', { sourceId: image, type: 'color_filter_v2', name: 'c' });
    if (complex) {
      await add('media', { local_file: clip, looping: true });
      const second = await add('image', { file: still });
      await app.req('filter.add', { sourceId: second, type: 'color_filter_v2', name: 'c' });
      await add('color', { width: 800, height: 200, color: 0x80ff8800 });
      await add('text', { text });
    }
    if (browser) await add('browser', { is_local_file: true, local_file: page, width: 640, height: 360 });
    for (const c of (await app.req('audio.list')).channels.filter((x) => x.id.startsWith('global:'))) await app.req('audio.setMuted', { id: c.id, muted: true });
    out = (await app.req('output.list')).outputs.find((o) => o.name.startsWith('Local A'));
    const rec = await app.req('recording.start');
    await app.req('output.start', { id: out.id });
    const result = await measure(program, round, app.pid, () => app.exit === null);
    const state = (await app.req('output.list')).outputs.find((o) => o.id === out.id);
    result.state = state.state;
    await app.req('output.stop', { id: out.id });
    await app.req('recording.stop');
    await sleep(3000);
    rmSync(rec.path, { force: true });
    return result;
  } finally {
    await app.quit();
    purgeKeys(data);
    const file = `${data}/logs/desktop.log`;
    if (existsSync(file)) log(`${program} round ${round} frames: ${JSON.stringify(frameLines(readFileSync(file, 'utf8')))}`);
  }
};

const obsRun = async (round) => {
  const cfg = `${obsDir}/config/obs-studio`;
  const profile = `${cfg}/basic/profiles/bs-wp3`;
  mkdirSync(profile, { recursive: true });
  mkdirSync(`${cfg}/basic/scenes`, { recursive: true });
  mkdirSync(`${work}/obs-recordings`, { recursive: true });
  writeFileSync(`${cfg}/global.ini`, '[General]\nFirstRun=true\nConfirmOnExit=false\nEnableAutoUpdates=false\n');
  writeFileSync(`${cfg}/user.ini`, '[General]\nFirstRun=true\nConfirmOnExit=false\n[Basic]\nProfile=bs-wp3\nProfileDir=bs-wp3\nSceneCollection=bs-wp3\nSceneCollectionFile=bs-wp3\n[BasicWindow]\nWarnBeforeStartingStream=false\nWarnBeforeStoppingStream=false\nWarnBeforeStoppingRecord=false\n');
  writeFileSync(`${profile}/basic.ini`, `[General]\nName=bs-wp3\n[Video]\nBaseCX=1920\nBaseCY=1080\nOutputCX=1920\nOutputCY=1080\nFPSCommon=60\nScaleType=bicubic\n[Output]\nMode=Advanced\n[AdvOut]\nEncoder=obs_nvenc_h264_tex\nRecEncoder=none\nRecType=Standard\nRecFormat2=mkv\nRecFilePath=${work}/obs-recordings\nTrack1Bitrate=160\n`);
  writeFileSync(`${profile}/streamEncoder.json`, JSON.stringify({ rate_control: 'CBR', bitrate: 6000, keyint_sec: 2, preset: 'p5', tune: 'hq', multipass: 'qres', profile: 'high', bf: 2 }));
  writeFileSync(`${profile}/service.json`, JSON.stringify({ type: 'rtmp_custom', settings: { server: 'rtmp://127.0.0.1:1935/live', key: 'bs-obs-fake', use_auth: false } }));
  const src = (name, id, settings, filters = []) => ({ name, id, versioned_id: id, settings, filters, enabled: true, mixers: id === 'ffmpeg_source' ? 255 : 0, volume: 1.0 });
  const item = (name, id) => ({ name, id, visible: true, pos: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, align: 5 });
  const filter = { name: 'c', id: 'color_filter', versioned_id: 'color_filter_v2', settings: {}, enabled: true };
  const sources = [src('media', 'ffmpeg_source', { local_file: clip, looping: true, is_local_file: true }), src('image', 'image_source', { file: still }, [filter])];
  if (complex) {
    sources.push(
      src('media2', 'ffmpeg_source', { local_file: clip, looping: true, is_local_file: true }),
      src('image2', 'image_source', { file: still }, [filter]),
      { ...src('color', 'color_source', { width: 800, height: 200, color: 0x80ff8800 }), versioned_id: 'color_source_v3' },
      { ...src('text', 'text_gdiplus', { text }), versioned_id: 'text_gdiplus_v3' },
    );
  }
  if (browser) sources.push(src('web', 'browser_source', { is_local_file: true, local_file: page, width: 640, height: 360 }));
  writeFileSync(`${cfg}/basic/scenes/bs-wp3.json`, JSON.stringify({
    name: 'bs-wp3', current_scene: 's', current_program_scene: 's', scene_order: [{ name: 's' }],
    sources: [...sources, { name: 's', id: 'scene', versioned_id: 'scene', settings: { id_counter: sources.length, items: sources.map((x, i) => item(x.name, i + 1)) } }],
  }));
  const proc = spawn(`${obsDir}/bin/64bit/obs64.exe`, ['--portable', '--multi', '--disable-updater', '--disable-shutdown-check', '--profile', 'bs-wp3', '--collection', 'bs-wp3', '--startstreaming', '--startrecording'], { cwd: `${obsDir}/bin/64bit`, stdio: 'ignore' });
  try {
    const result = await measure('obs', round, proc.pid, () => proc.exitCode === null);
    const paths = await (await fetch('http://127.0.0.1:9997/v3/paths/list')).json();
    result.state = paths.items.some((p) => p.ready && p.name === 'live/bs-obs-fake') ? 'Streaming' : 'not received';
    return result;
  } finally {
    // Ask our own OBS window to close so it stops its outputs and writes its frame counts.
    if (proc.exitCode === null) spawnSync('taskkill', ['/PID', String(proc.pid)]);
    for (let i = 0; i < 60 && proc.exitCode === null; i++) await sleep(500);
    if (proc.exitCode === null) {
      log('obs did not close by itself; ending our process');
      proc.kill();
      await sleep(2000);
    }
    const dir = `${cfg}/logs`;
    if (existsSync(dir)) {
      const text = readdirSync(dir).map((f) => readFileSync(`${dir}/${f}`, 'utf8')).join('\n');
      writeFileSync(`${work}/obs-${round}.log`, text);
      log(`obs round ${round} frames: ${JSON.stringify(frameLines(text))}`);
    }
    rmSync(`${obsDir}/config`, { recursive: true, force: true });
    rmSync(`${work}/obs-recordings`, { recursive: true, force: true });
  }
};

const server = startServer(0);
const results = [];
try {
  await sleep(1500);
  for (let round = 1; round <= rounds; round++) {
    for (const name of programs) {
      const r = { program: name, round, ...(await (name === 'obs' ? obsRun(round) : onframe(round, name))) };
      results.push(r);
      log(JSON.stringify(r));
      await sleep(15000);
    }
  }
} finally {
  server.kill();
  writeFileSync(`${work}/summary.json`, JSON.stringify({ minutes, rounds, complex, browser, programs, results }, null, 1));
}
