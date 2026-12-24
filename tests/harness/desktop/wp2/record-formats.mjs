// FLV and MPEG-TS recording, and chapter markers in hybrid MP4 (by command, WebSocket refusal when idle).
// Usage: node record-formats.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const probe = (file) =>
  JSON.parse(spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-show_format', '-show_streams', '-show_chapters', '-of', 'json', file], { encoding: 'utf8' }).stdout || '{}');

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const cfg = await app.req('config.list');
  const profile = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
  const id = profile.recordingPresetId;
  const recording = async () => (await app.req('output.list')).recording;
  const record = async (container, during = async () => {}) => {
    await app.req('config.update', { kind: 'recordingPreset', id, data: { container } });
    await sleep(1000);
    const before = new Set(readdirSync(`${data}/recordings`));
    await app.req('recording.start');
    for (let i = 0; i < 40 && (await recording()).state !== 'Streaming'; i++) await sleep(250);
    await sleep(1500);
    await during();
    await sleep(1500);
    await app.req('recording.stop');
    for (let i = 0; i < 40 && (await recording()).state !== 'Idle'; i++) await sleep(250);
    await sleep(500);
    const file = readdirSync(`${data}/recordings`).find((f) => !before.has(f));
    return { file, info: file ? probe(`${data}/recordings/${file}`) : {} };
  };
  mkdirSync(`${data}/recordings`, { recursive: true });
  for (const [container, ext, format] of [['flv', '.flv', 'flv'], ['mpegts', '.ts', 'mpegts']]) {
    const r = await record(container);
    const codecs = (r.info.streams ?? []).map((s) => s.codec_name).sort().join();
    check(`records ${container}`, r.file?.endsWith(ext) && r.info.format?.format_name === format && codecs === 'aac,h264' && Number(r.info.format.duration) > 2, `${r.file} ${r.info.format?.format_name} ${codecs} ${r.info.format?.duration}`);
    const refused = await app.raw('recording.addChapter', {});
    check(`${container} has no chapters`, !refused.ok, JSON.stringify(refused.error));
  }
  const r = await record('mp4', async () => {
    await app.req('recording.addChapter', { name: '첫 장면' });
    await sleep(1000);
    await app.req('recording.addChapter', {});
    check('the record bar offers a chapter button', await app.evaluate(`!!document.querySelector('[data-testid=rec-chapter]')`));
  });
  const titles = (r.info.chapters ?? []).map((c) => c.tags?.title);
  check('the chapters are in the MP4', titles.includes('첫 장면') && titles.length >= 2, JSON.stringify(titles));
  const bad = await app.raw('config.update', { kind: 'recordingPreset', id, data: { container: 'flv', audio: { tracks: [{ track: 1 }, { track: 2 }] } } });
  check('FLV with two audio tracks is refused', !bad.ok && /format_codec/.test(bad.error.message), JSON.stringify(bad.error));
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  if (!fail) rmSync(`${data}/recordings`, { recursive: true, force: true }); // test video this run made
  console.log(`RECORDFORMATS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
