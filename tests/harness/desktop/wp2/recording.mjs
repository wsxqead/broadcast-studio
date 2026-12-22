// WP2: pause / split / remux / replay buffer / stream delay, alone and together. Local servers, fake keys.
// Usage: node recording.mjs <workdir>   Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { launch, startServer, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2];
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const duration = (f) => {
  const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' });
  return p.status === 0 ? Number(p.stdout.trim()) : NaN;
};
const bytes = async (port) => {
  const r = await (await fetch(`http://127.0.0.1:${port}/v3/paths/list`)).json();
  return r.items.filter((p) => p.ready).reduce((n, p) => n + p.bytesReceived, 0);
};
const until = async (what, fn, ms = 20000) => {
  for (let t = 0; t < ms; t += 250) {
    const v = await fn();
    if (v) return v;
    await sleep(250);
  }
  return null;
};

const servers = [startServer(0), startServer(1)];
let app;
try {
  app = await launch(`${work}/data`);
  const events = [];
  const got = async () => app.evaluate('window.__ev');
  const cfg = await app.req('config.list');
  const profile = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
  const rp = profile.recordingPresetId;
  const list = async () => app.req('output.list');
  const state = async (which) => (await list())[which]?.state;
  await app.req('config.update', { kind: 'recordingPreset', id: rp, data: { separateEncoder: true, container: 'mkv', autoRemux: true, split: { enabled: true, minutes: 0, sizeMb: 0 }, replay: { seconds: 8, maxMb: 256 } } });

  // 1. pause, resume, split, automatic remux
  const first = (await app.req('recording.start')).path;
  await until('streaming', async () => (await state('recording')) === 'Streaming');
  await sleep(4000);
  await app.req('recording.pause');
  check('paused state is reported', (await list()).recording.paused === true);
  await sleep(5000);
  await app.req('recording.resume');
  await sleep(3000);
  await app.req('recording.split');
  await sleep(3000);
  const rec = (await list()).recording;
  check('split makes a second file', rec.fileCount === 2, `files=${rec.fileCount}`);
  await app.req('recording.stop');
  const remuxed = await until('remux', async () => ((await got()).filter((e) => e.event === 'recording.remuxed').length >= 2 ? await got() : null), 30000);
  console.log('  events', JSON.stringify(await got()).slice(0, 400));
  check('both files remuxed to MP4', !!remuxed && remuxed.every((e) => e.event !== 'recording.remuxed' || e.data.ok));
  const dir = dirname(first);
  const files = readdirSync(dir).filter((f) => !f.startsWith('replay-'));
  const mkv = files.filter((f) => f.endsWith('.mkv'));
  const total = mkv.reduce((n, f) => n + duration(join(dir, f)), 0);
  check('paused time is not in the recording (about 10 s of 15)', total > 8.5 && total < 12, `${mkv.length} mkv, ${total.toFixed(1)} s`);
  const mp4 = files.filter((f) => f.endsWith('.mp4'));
  check('MP4 copies play as long as their sources', mp4.length === 2 && Math.abs(mp4.reduce((n, f) => n + duration(join(dir, f)), 0) - total) < 1, mp4.join(', '));
  check('no temporary remux file left', !files.some((f) => f.includes('.remux-')));
  // manual remux never replaces an existing file
  await app.req('recording.remux', { name: mkv[0] });
  await until('remux 3', async () => (await got()).filter((e) => e.event === 'recording.remuxed').length >= 3);
  check('second remux takes a new name', readdirSync(dir).filter((f) => f.endsWith('.mp4')).length === 3);

  // 2. automatic split by time (1 minute is the smallest limit: covered by size here)
  await app.req('config.update', { kind: 'recordingPreset', id: rp, data: { autoRemux: false, split: { enabled: true, minutes: 0, sizeMb: 3 } } });
  await app.req('recording.start');
  await sleep(14000);
  const auto = (await list()).recording.fileCount;
  await app.req('recording.stop');
  await until('idle', async () => (await state('recording')) === 'Idle');
  check('size limit splits automatically', auto >= 2, `files=${auto} after 14 s at 6 Mbps, limit 3 MB`);
  await app.req('config.update', { kind: 'recordingPreset', id: rp, data: { split: { enabled: false, minutes: 0, sizeMb: 0 } } });
  let r = await app.raw('recording.split');
  check('split refused when off', !r.ok && /rec_split_off/.test(r.error.message));

  // 3. stream + recording (own encoder) + replay buffer together
  const outs = (await list()).outputs;
  const a = outs.find((o) => o.name.startsWith('Local A'));
  const b = outs.find((o) => o.name.startsWith('Local B'));
  await app.req('output.start', { id: b.id });
  await until('live', async () => (await list()).outputs.find((o) => o.id === b.id).state === 'Streaming');
  await app.req('recording.start');
  await app.req('replay.start');
  await until('both', async () => (await state('recording')) === 'Streaming' && (await state('replay')) === 'Streaming');
  await sleep(3000);
  await app.req('recording.pause');
  const before = await bytes(9987);
  await sleep(3000);
  const after = await bytes(9987);
  check('stream keeps sending while the recording is paused', after > before + 500000, `${after - before} bytes in 3 s`);
  await app.req('recording.resume');
  await sleep(9000);
  await app.req('replay.save');
  const saved = await until('saved', async () => (await got()).find((e) => e.event === 'replay.saved'));
  const replayFile = saved && join(dir, saved.data.name);
  const rd = replayFile && existsSync(replayFile) ? duration(replayFile) : NaN;
  check('replay saved with about the set length', rd > 5 && rd < 12, `${saved?.data.name} ${rd} s`);
  await app.req('replay.stop');
  await app.req('recording.stop');
  await app.req('output.stop', { id: b.id });
  await until('all idle', async () => (await state('recording')) === 'Idle' && (await state('replay')) === 'Idle' && (await list()).outputs.every((o) => o.state === 'Idle'));
  r = await app.raw('replay.save');
  check('save refused when the buffer is off', !r.ok && /replay_off/.test(r.error.message));

  // 4. pause and encoder sharing
  const setRec = async (data) => { await sleep(1500); await app.req('config.update', { kind: 'recordingPreset', id: rp, data }); };
  const idle = async () => { await until('idle', async () => (await state('recording')) === 'Idle' && (await list()).outputs.every((o) => o.state === 'Idle')); };
  const liveB = async () => { await app.req('output.start', { id: b.id }); await until('live', async () => (await list()).outputs.find((o) => o.id === b.id).state === 'Streaming'); };
  await setRec({ encoderMode: 'stream', streamPresetId: b.id, separateEncoder: false });
  await liveB();
  await app.req('recording.start');
  await until('rec', async () => (await state('recording')) === 'Streaming');
  r = await app.raw('recording.pause');
  check('a recording sharing the encoder with a live stream refuses pause', !r.ok && /rec_pause_shared/.test(r.error.message), JSON.stringify(r.error));
  await app.req('recording.stop');
  await app.req('output.stop', { id: b.id });
  await idle();
  await sleep(1500);
  await app.req('recording.start');
  await until('rec', async () => (await state('recording')) === 'Streaming');
  r = await app.raw('recording.pause');
  check('the same recording alone can be paused', r.ok, JSON.stringify(r.error ?? ''));
  await liveB();
  const p0 = await bytes(9987);
  await sleep(3000);
  const p1 = await bytes(9987);
  check('a stream started during the pause does not take the paused encoder', p1 > p0 + 500000, `${p1 - p0} bytes in 3 s`);
  await app.req('recording.stop');
  await app.req('output.stop', { id: b.id });
  await idle();
  await setRec({ encoderMode: 'own', separateEncoder: true });

  // 5. stream delay
  await app.req('config.update', { kind: 'streamPreset', id: a.id, data: { delay: { sec: 8, preserve: true } } });
  const t0 = Date.now();
  await app.req('output.start', { id: a.id });
  const arrived = await until('data', async () => ((await bytes(9997)) > 100000 ? Date.now() - t0 : null), 40000);
  check('delayed stream reaches the server after the delay', arrived !== null && arrived > 7000, `${arrived} ms (delay 8 s)`);
  const astate = async () => (await list()).outputs.find((o) => o.id === a.id).state;
  await app.req('output.stop', { id: a.id });
  await sleep(2000);
  const mid = await astate();
  const t1 = Date.now();
  await app.req('output.stop', { id: a.id });
  await until('idle', async () => (await astate()) === 'Idle');
  check('second stop cuts the delayed stream at once', mid === 'Stopping' && (await astate()) === 'Idle' && Date.now() - t1 < 4000, `after first stop: ${mid}, then ${Date.now() - t1} ms`);

  // 6. new hotkey actions
  const actions = ['record.pause', 'record.unpause', 'record.split', 'replay.start', 'replay.stop', 'replay.save'];
  r = await app.raw('hotkey.set', { bindings: actions.map((action, i) => ({ action, code: `F${13 + i}`, ctrl: false, alt: false, shift: false, global: false })) });
  check('new hotkey actions are accepted', r.ok, JSON.stringify(r.error ?? ''));

  await sleep(1500);
  // 7. quit with a delayed stream and a replay buffer running
  await app.req('output.start', { id: a.id });
  await app.req('replay.start');
  await sleep(3000);
  const t2 = Date.now();
  const code = await app.quit();
  check('quit does not wait for the stream delay', code === 0 && Date.now() - t2 < 6000, `exit=${code} ${Date.now() - t2} ms`);
  app = null;
} catch (e) {
  fail++;
  console.log(`FAIL exception — ${e.stack}`);
} finally {
  if (app && app.exit === null) app.proc.kill();
  servers.forEach((s) => s.kill());
  await sleep(500);
  purgeKeys(`${work}/data`);
  console.log(`RECORDING passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
