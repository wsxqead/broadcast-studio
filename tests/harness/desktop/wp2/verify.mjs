// Replay file names (repeated saves, two instances in one folder) and what happens to an MP4 conversion when
// the program is closed, closed twice or killed. Files are checked with ffprobe and by their sizes.
// Own data folders, nothing leaves this PC. Usage: node verify.mjs <new workdir>   Env: BS_PREVIEW, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const tool = (name, args) => spawnSync(`${process.env.BS_FFMPEG_BIN}/${name}.exe`, args, { encoding: 'utf8', maxBuffer: 16 << 20 });
const duration = (f) => Number(tool('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).stdout?.trim() || NaN);
const until = async (fn, ms = 30000) => {
  for (let t = 0; t < ms; t += 200) {
    const v = await fn();
    if (v) return v;
    await sleep(200);
  }
  return null;
};
const log = () => readFileSync(`${data}/logs/desktop.log`, 'utf8');

const COPIES = 10;
const shared = `${work}/shared`;
mkdirSync(shared, { recursive: true });
const apps = [];
try {
  const a = await launch(data);
  apps.push(a);
  await a.req('settings.set', { recordingFolder: shared });
  const cfg = await a.req('config.list');
  const rp = cfg.items.profile.find((p) => p.id === cfg.activeProfileId).recordingPresetId;
  await a.req('config.update', { kind: 'recordingPreset', id: rp, data: { container: 'mkv', replay: { seconds: 6, maxMb: 256 } } });
  const saved = async (app) => (await app.evaluate('window.__ev')).filter((e) => e.event === 'replay.saved').map((e) => e.data.name);
  const running = async (app, which) => (await app.req('output.list'))[which]?.state === 'Streaming';

  // 1. repeated saves: every one its own file, also two within one second
  await a.req('replay.start');
  await until(() => running(a, 'replay'));
  await sleep(4000);
  for (let i = 0; i < 4; i++) {
    const n = (await saved(a)).length;
    await a.req('replay.save');
    await until(async () => (await saved(a)).length > n, 10000);
  }
  let names = await saved(a);
  const files = () => readdirSync(shared).filter((f) => f.startsWith('replay-'));
  check('four saves in a row give four files', names.length === 4 && new Set(names).size === 4 && files().length === 4, names.join(', '));
  check('every one plays', names.every((f) => duration(join(shared, f)) > 2), names.map((f) => duration(join(shared, f))).join(' '));
  check('saves fell into the same second (the case that overwrote)', new Set(names.map((f) => f.replace(/-\d+\.mkv$|\.mkv$/, ''))).size < 4, names.join(', '));

  // 2. a paused recording shares the encoder with the replay buffer: saving is refused, not silently lost
  await a.req('recording.start');
  await until(() => running(a, 'recording'));
  await sleep(1500);
  const paused = await a.raw('recording.pause');
  if (paused.ok) {
    const r = await a.raw('replay.save');
    check('save while the shared encoder is paused is refused', !r.ok && /rec_paused/.test(r.error.message), JSON.stringify(r.error ?? 'accepted'));
    await a.req('recording.resume');
  } else check('pause for the replay check', false, JSON.stringify(paused.error));
  await a.req('recording.stop');
  await a.req('replay.stop');
  await sleep(2000);

  // 2b. resumed and stopped within one video frame: libobs used to stay "stopping" for good
  const idle = async () => (await a.req('output.list')).recording.state === 'Idle';
  let ended = true;
  for (let i = 0; i < 4 && ended; i++) {
    await a.req('recording.start');
    await until(() => running(a, 'recording'));
    await sleep(800);
    await a.req('recording.pause');
    await a.req('recording.resume');
    await a.req('recording.stop');
    ended = !!(await until(idle, 10000));
    await sleep(1500);
  }
  check('pause, resume and stop at once: the recording ends (4 times)', ended);

  // 3. two instances record and keep a replay into the same folder at the same time
  await a.req('instance.create', { name: 'second', copy: true });
  const b = await launch(data, { port: 9224, args: ['--instance', 'second'] });
  apps.push(b);
  await b.req('settings.set', { recordingFolder: shared });
  const before = new Set(readdirSync(shared));
  await a.req('recording.start');
  await b.req('recording.start');
  await a.req('replay.start');
  await b.req('replay.start');
  await until(async () => (await running(a, 'replay')) && (await running(b, 'replay')));
  await sleep(5000);
  await Promise.all([a.req('replay.save'), b.req('replay.save')]);
  await sleep(2500);
  await Promise.all([a.req('replay.stop'), b.req('replay.stop')]);
  await Promise.all([a.req('recording.stop'), b.req('recording.stop')]);
  await sleep(2500);
  const made = readdirSync(shared).filter((f) => !before.has(f));
  check('two recordings and two replays, all different and playable', made.length === 4 && made.filter((f) => f.includes('second-')).length === 2 && made.every((f) => duration(join(shared, f)) > 3), made.join(', '));
  await b.quit();

  // 4. conversion: material big enough to still be running when the program is asked to close
  const big = `${shared}/big-0.mkv`;
  tool('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=60:d=80', '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', big]);
  const size = statSync(big).size;
  const sources = [big];
  for (let i = 1; i < COPIES; i++) {
    linkSync(big, `${shared}/big-${i}.mkv`); // same data: the conversions read it again, no extra space
    sources.push(`${shared}/big-${i}.mkv`);
  }
  const intact = () => sources.every((f) => statSync(f).size === size);
  const converted = () => readdirSync(shared).filter((f) => /^big-\d.*\.mp4$/.test(f) && !f.includes('.remux-'));
  const temps = () => readdirSync(shared).filter((f) => f.includes('.remux-'));
  console.log(`  source ${(size / 1e6).toFixed(0)} MB x ${sources.length}`);

  // 4a. close waits, a second close gives the conversion up
  for (let i = 0; i < COPIES; i++) await a.req('recording.remux', { name: `big-${i}.mkv` });
  await a.raw('app.quit', { confirmed: true }).catch(() => undefined);
  await sleep(300);
  const waiting = a.exit === null && converted().length < COPIES;
  check('closing waits for the conversion', waiting, `alive=${a.exit === null} done=${converted().length}/${COPIES}`);
  const pending = await a.evaluate(`document.body.innerText`).catch(() => '');
  check('the shutdown window says what it waits for', /MP4/.test(pending), pending.replace(/\s+/g, ' ').slice(-160));
  spawnSync('powershell', ['-NoProfile', '-Command', `(Get-Process -Id ${a.pid}).CloseMainWindow() | Out-Null`]);
  await until(async () => a.exit !== null, 30000);
  check('a second close ends the program', a.exit === 0, `exit=${a.exit}`);
  check('sources are untouched and no temporary file stays', intact() && temps().length === 0 && converted().length < COPIES, `mp4=${converted().length} temp=${temps()}`);
  const done = converted();
  check('the copies that were finished are complete', done.every((f) => Math.abs(duration(join(shared, f)) - 80) < 0.5), done.join(', '));

  // 4b. killed during the conversion: the unfinished copy is removed at the next start
  const c = await launch(data);
  apps.push(c);
  for (let i = 0; i < COPIES; i++) await c.req('recording.remux', { name: `big-${i}.mkv` });
  await until(async () => temps().length > 0, 10000);
  const left = temps();
  c.proc.kill();
  await until(async () => c.exit !== null);
  writeFileSync(`${shared}/gone.remux-999999.mp4`, 'no source for this one');
  check('a killed run leaves a temporary file', left.length > 0 && existsSync(join(shared, left[0])), left.join(','));
  const d = await launch(data);
  apps.push(d);
  await sleep(1000);
  check('the next start removes it and keeps the sources', !left.some((f) => existsSync(join(shared, f))) && intact(), temps().join(',') || 'none');
  check('a copy whose source is gone is kept', existsSync(`${shared}/gone.remux-999999.mp4`));
  const listed = (await d.req('recording.list')).items.map((i) => i.name);
  check('temporary files are not listed as recordings', !listed.some((f) => f.includes('.remux-')), listed.filter((f) => f.includes('remux')).join(','));

  // 4c. closing with a short conversion simply finishes it
  const count = converted().length;
  await d.req('recording.remux', { name: 'big-0.mkv' });
  await d.req('recording.remux', { name: 'big-1.mkv' });
  await d.raw('app.quit', { confirmed: true }).catch(() => undefined);
  await until(async () => d.exit !== null, 60000);
  check('closing finishes the queued conversions, then exits', d.exit === 0 && converted().length === count + 2 && temps().length === 1, `exit=${d.exit} mp4=+${converted().length - count}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  for (const app of apps) if (app.exit === null) app.proc.kill();
  await sleep(800);
  purgeKeys(data);
  if (!fail) // several GB of test video this run made (its own shared folder)
    for (const f of readdirSync(`${work}/shared`)) if (/\.(mkv|mp4)$/.test(f)) rmSync(`${work}/shared/${f}`, { force: true });
  console.log(`VERIFY passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
