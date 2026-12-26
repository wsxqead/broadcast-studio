// REC-10: several files chosen at once are all remuxed; a refused one does not stop the rest.
// The Windows dialog itself is replaced by --dialog-file (paths joined with '|').
// Usage: node remux-batch.mjs <new workdir>  Env: BS_PREVIEW
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const dir = `${data}/recordings`;
mkdirSync(dir, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const cfg = await app.req('config.list');
  const id = cfg.items.profile.find((p) => p.id === cfg.activeProfileId).recordingPresetId;
  const recording = async () => (await app.req('output.list')).recording;
  await app.req('config.update', { kind: 'recordingPreset', id, data: { container: 'mkv', autoRemux: false } });
  await sleep(1000);
  for (let n = 0; n < 2; n++) {
    await app.req('recording.start');
    for (let i = 0; i < 40 && (await recording()).state !== 'Streaming'; i++) await sleep(250);
    await sleep(2000);
    await app.req('recording.stop');
    for (let i = 0; i < 60 && (await recording()).state !== 'Idle'; i++) await sleep(250);
    await sleep(1100); // file names are by the second
  }
  await app.quit();
  const sources = readdirSync(dir).filter((f) => f.endsWith('.mkv'));
  check('two MKV files were recorded', sources.length === 2, sources.join());
  writeFileSync(`${dir}/not-video.txt`, 'x');
  const list = [...sources, 'not-video.txt'].map((f) => `${dir}/${f}`.replaceAll('/', '\\')).join('|');

  app = await launch(data, { args: ['--dev-template', '--dialog-file', list] });
  const r = await app.req('recording.remuxPick');
  check('two files are queued, the text file is refused', r.queued === 2 && r.refused === 1, JSON.stringify(r));
  let mp4 = [];
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    mp4 = readdirSync(dir).filter((f) => f.endsWith('.mp4') && !f.includes('.remux-'));
    if (mp4.length >= 2) break;
  }
  check('both become MP4 files', mp4.length === 2, mp4.join());
  check('the sources are kept', sources.every((f) => readdirSync(dir).includes(f)));
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  if (!fail) rmSync(dir, { recursive: true, force: true });
  console.log(`REMUXBATCH passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
