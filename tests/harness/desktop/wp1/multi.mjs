// WP1 multi-instance checks: 3 Onframe instances (separate data folders, separate local servers) plus,
// optionally, the OBS 33.0.3 build in portable mode with its own config. Fake keys, 127.0.0.1 only.
// Usage: node multi.mjs <workdir> [obs rundir]   Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readdirSync, rmSync, existsSync, statSync } from 'node:fs';
import { launch, startServer, win, sleep, purgeKeys, EXE, PREVIEW } from './app.mjs';

const work = process.argv[2];
const obsDir = process.argv[3];
const OBS_PROFILE = 'bs-wp1';
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const servers = [];
const apps = [];
let obs;
const api = [9997, 9987, 9977];
/** bytes received by server i for its ready paths */
const received = async (i) => {
  const r = await (await fetch(`http://127.0.0.1:${api[i]}/v3/paths/list`)).json();
  return Object.fromEntries(r.items.filter((p) => p.ready).map((p) => [p.name, p.bytesReceived]));
};
const growing = async (i, name) => {
  const a = (await received(i))[name];
  await sleep(2000);
  const b = (await received(i))[name];
  return a !== undefined && b > a;
};

function startObs() {
  const cfg = `${obsDir}/config/obs-studio`;
  if (existsSync(`${obsDir}/config`)) throw new Error(`${obsDir}/config already exists: not touching it`);
  const profile = `${cfg}/basic/profiles/${OBS_PROFILE}`;
  mkdirSync(profile, { recursive: true });
  mkdirSync(`${cfg}/basic/scenes`, { recursive: true });
  mkdirSync(`${work}/obs-recordings`, { recursive: true });
  writeFileSync(`${cfg}/global.ini`, '[General]\nFirstRun=true\nConfirmOnExit=false\nEnableAutoUpdates=false\n');
  writeFileSync(`${cfg}/user.ini`, `[General]\nFirstRun=true\nConfirmOnExit=false\n[Basic]\nProfile=${OBS_PROFILE}\nProfileDir=${OBS_PROFILE}\nSceneCollection=${OBS_PROFILE}\nSceneCollectionFile=${OBS_PROFILE}\n[BasicWindow]\nWarnBeforeStartingStream=false\nWarnBeforeStoppingStream=false\nWarnBeforeStoppingRecord=false\n`);
  writeFileSync(`${profile}/basic.ini`, `[General]\nName=${OBS_PROFILE}\n[Video]\nBaseCX=1280\nBaseCY=720\nOutputCX=1280\nOutputCY=720\nFPSCommon=30\n[Output]\nMode=Simple\n[SimpleOutput]\nVBitrate=2500\nABitrate=128\nStreamEncoder=nvenc\nRecQuality=Small\nRecEncoder=nvenc\nRecFormat2=mkv\nFilePath=${work}/obs-recordings\n`);
  writeFileSync(`${profile}/service.json`, JSON.stringify({ type: 'rtmp_custom', settings: { server: 'rtmp://127.0.0.1:1935/live', key: 'bs-obs-fake', use_auth: false } }));
  writeFileSync(`${cfg}/basic/scenes/${OBS_PROFILE}.json`, JSON.stringify({
    name: OBS_PROFILE, current_scene: 's', current_program_scene: 's', scene_order: [{ name: 's' }],
    sources: [{ name: 's', id: 'scene', versioned_id: 'scene', settings: { items: [] } }],
  }));
  return spawn(`${obsDir}/bin/64bit/obs64.exe`, ['--portable', '--multi', '--disable-updater', '--disable-shutdown-check', '--profile', OBS_PROFILE, '--collection', OBS_PROFILE, '--startstreaming', '--startrecording'], { cwd: `${obsDir}/bin/64bit`, stdio: 'ignore' });
}

try {
  for (let i = 0; i < 3; i++) servers.push(startServer(i));
  await sleep(1500);
  // three instances, one after another, each with its own data folder
  for (let i = 0; i < 3; i++) {
    const app = await launch(`${work}/data${i}`, { port: 9223 + i });
    apps.push(app);
  }
  await sleep(2000);
  check('three instances run at once', apps.every((a) => a.exit === null), apps.map((a) => a.pid).join(','));

  // same data folder twice is refused
  const dup = spawnSync(EXE, ['--data-dir', `${work}/data0`.replaceAll('/', '\\'), '--dev-template'], { cwd: `${PREVIEW}/runtime/bin/64bit`, timeout: 4000 });
  // it shows a message box and waits; the timeout ends only that second process
  check('second start on the same data folder does not run', dup.status === 2 || dup.error?.code === 'ETIMEDOUT', `status=${dup.status} ${dup.error?.code ?? ''}`);

  // instance i streams "Local A|B|C" to server i and records
  const names = ['Local A', 'Local B', 'Local C'];
  const ids = [];
  const recs = [];
  for (let i = 0; i < 3; i++) {
    const cfg = await apps[i].req('config.list');
    const prof = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
    await apps[i].req('config.rename', { kind: 'profile', id: prof.id, name: `instance-${i}` });
    await apps[i].req('scene.create', { name: `only-in-${i}` });
    const out = (await apps[i].req('output.list')).outputs.find((o) => o.name.startsWith(names[i]));
    ids.push(out.id);
    recs.push((await apps[i].req('recording.start')).path);
    await apps[i].req('output.start', { id: out.id });
  }
  if (obsDir) obs = startObs();
  await sleep(obsDir ? 15000 : 8000);
  const state = async (i) => {
    const l = await apps[i].req('output.list');
    return { out: l.outputs.find((o) => o.id === ids[i]), rec: l.recording };
  };
  for (let i = 0; i < 3; i++) {
    const s = await state(i);
    check(`instance ${i} streams and records`, s.out.state === 'Streaming' && s.rec.state !== 'Idle', `stream=${s.out.state} dropped=${s.out.droppedFrames} rec=${s.rec.state} enc=${s.rec.encoderName}`);
    console.log(`  server ${i} paths ${Object.keys(await received(i))}`);
  }
  const key = async (i) => Object.keys(await received(i)).find((k) => k.includes('bs-ms'));
  const keys = [await key(0), await key(1), await key(2)];
  check('each server receives its own instance', keys.every(Boolean), keys.join(' '));
  if (obsDir) {
    check('OBS 33.0.3 runs next to them', obs.exitCode === null);
    check('OBS stream reaches server 0', await growing(0, 'live/bs-obs-fake'));
    check('OBS recording file grows', readdirSync(`${work}/obs-recordings`).some((f) => statSync(`${work}/obs-recordings/${f}`).size > 10000));
  }
  const gpu = spawnSync('nvidia-smi', ['--query-gpu=encoder.stats.sessionCount,utilization.encoder,utilization.gpu,memory.used', '--format=csv,noheader'], { encoding: 'utf8' });
  console.log(`  nvidia-smi sessions,enc%,gpu%,vram: ${gpu.stdout?.trim()}`);

  // normal exit of instance 2, then a crash of instance 1: the others keep going
  await apps[2].raw('app.quit', { confirmed: true });
  for (let i = 0; i < 80 && apps[2].exit === null; i++) await sleep(500);
  check('instance 2 exits normally while live', apps[2].exit === 0, `exit=${apps[2].exit}`);
  check('instance 0 keeps sending', await growing(0, keys[0]));
  check('instance 1 keeps sending', await growing(1, keys[1]));
  apps[1].proc.kill(); // our own process, simulated crash
  await sleep(3000);
  check('instance 0 keeps sending after instance 1 was killed', await growing(0, keys[0]));
  check('instance 0 recording still runs', (await state(0)).rec.state !== 'Idle');
  if (obsDir) check('OBS keeps sending after the crash', await growing(0, 'live/bs-obs-fake'));

  // the killed instance restarts with its own settings intact
  apps[1] = await launch(`${work}/data1`, { port: 9241 });
  const cfg1 = await apps[1].req('config.list');
  const scenes1 = (await apps[1].req('scene.list')).scenes.map((s) => s.name);
  check('restart after the crash keeps its own profile and scenes', cfg1.items.profile.some((p) => p.name === 'instance-1') && scenes1.includes('only-in-1') && !scenes1.includes('only-in-0'), scenes1.join(','));

  await apps[0].req('output.stop', { id: ids[0] });
  await apps[0].req('recording.stop');
  await sleep(2500);
  if (obs) {
    const w = win(obs.pid, 'list').find((x) => x.class.startsWith('Qt'));
    if (w) spawnSync('py', ['-I', '-c', `import ctypes;ctypes.windll.user32.PostMessageW(${w.hwnd},0x10,0,0)`]);
    for (let i = 0; i < 60 && obs.exitCode === null; i++) await sleep(500);
    check('OBS closes cleanly', obs.exitCode === 0, `exit=${obs.exitCode}`);
  }
  check('instance 0 exits', (await apps[0].quit()) === 0);
  check('instance 1 exits', (await apps[1].quit()) === 0);
  for (let i = 0; i < 3; i++) {
    const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', recs[i]], { encoding: 'utf8' });
    check(`instance ${i} recording is readable${i === 1 ? ' (killed while recording, MKV)' : ''}`, p.status === 0 && !!p.stdout.trim(), `${p.stdout.trim()}s ${p.stderr.trim().slice(0, 80)}`);
  }
} catch (e) {
  fail++;
  console.log(`FAIL exception — ${e.stack}`);
} finally {
  apps.forEach((a) => a.exit === null && a.proc.kill());
  if (obs && obs.exitCode === null) obs.kill();
  servers.forEach((s) => s.kill());
  await sleep(1000);
  if (obsDir && obs) rmSync(`${obsDir}/config`, { recursive: true, force: true }); // created by this run only
  for (let i = 0; i < 3; i++) purgeKeys(`${work}/data${i}`);
  console.log(`MULTI passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0); // ends a half-started instance too (exit handler in app.mjs)
}
