// The update gate while a recording is converted to MP4. Needs a run folder that looks installed (a staged
// folder holding install-manifest.txt), given as BS_PREVIEW; all data goes to <workdir> (--data-dir).
// Nothing is downloaded or installed. Usage: node verify-update.mjs <new workdir>   Env: BS_PREVIEW, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { linkSync, mkdirSync, rmSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const folder = `${work}/videos`;
mkdirSync(folder, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
let app;
try {
  spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=60:d=80', '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', `${folder}/big-0.mkv`]);
  for (let i = 1; i < 10; i++) linkSync(`${folder}/big-0.mkv`, `${folder}/big-${i}.mkv`);
  app = await launch(data);
  await app.req('settings.set', { recordingFolder: folder });
  const blocked = async () => (await app.req('update.getState')).blockedReason;
  check('nothing blocks an update when idle', (await blocked()) === '', await blocked());
  for (let i = 0; i < 10; i++) await app.req('recording.remux', { name: `big-${i}.mkv` });
  await sleep(200);
  check('an update is blocked while a recording is converted', (await blocked()) === 'busy-remux', await blocked());
  for (let i = 0; i < 240 && (await blocked()) !== ''; i++) await sleep(500);
  check('and allowed again when the conversion is done', (await blocked()) === '', await blocked());
  await app.quit();
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  if (!fail) rmSync(folder, { recursive: true, force: true }); // several GB of test video this run made
  console.log(`VERIFYUPDATE passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
