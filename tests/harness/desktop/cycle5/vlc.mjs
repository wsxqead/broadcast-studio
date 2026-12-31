// Cycle 5 (SRC-10): the VLC playlist source with the official VLC package, seen and heard in a recording.
// Test files are a red one with a 440 Hz tone and a blue one with a 1000 Hz tone.
// Usage: node vlc.mjs <new workdir>   Env: BS_PREVIEW, BS_FFMPEG_BIN, BS_VLC_DIR (unpacked vlc-x.y.z folder)
import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const media = `${work}/media`;
mkdirSync(media, { recursive: true });
mkdirSync(`${work}/rec`, { recursive: true });
const ffmpeg = `${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`;
process.env.ONFRAME_VLC_DIR = process.env.BS_VLC_DIR.replaceAll('/', '\\');
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const clip = (file, color, hz) => spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=1280x720:r=30:d=4`, '-f', 'lavfi', '-i', `sine=f=${hz}:r=48000:d=4`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', `${media}/${file}`]);
clip('a.mp4', 'red', 440);
clip('b.mp4', 'blue', 1000);

// What a moment of the recording shows and sounds like.
const at = (file, t) => {
  const picture = spawnSync(ffmpeg, ['-v', 'error', '-ss', `${t}`, '-i', file, '-frames:v', '1', '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']).stdout;
  const sound = spawnSync(ffmpeg, ['-v', 'error', '-ss', `${t}`, '-t', '0.4', '-i', file, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-']).stdout;
  let crossings = 0;
  let energy = 0;
  const n = Math.floor(sound.length / 2);
  for (let i = 1; i < n; i++) {
    const v = sound.readInt16LE(i * 2);
    if (v >= 0 !== sound.readInt16LE(i * 2 - 2) >= 0) crossings++;
    energy += v * v;
  }
  const [r, g, b] = picture.length >= 3 ? picture : [0, 0, 0];
  return {
    color: r > 80 && b < 40 && g < 40 ? 'red' : b > 80 && r < 40 && g < 40 ? 'blue' : r < 30 && g < 30 && b < 30 ? 'black' : `${r},${g},${b}`,
    hz: n && Math.sqrt(energy / n) > 100 ? Math.round(crossings / 2 / (n / 8000)) : 0,
  };
};
const tone = (s, hz) => Math.abs(s.hz - hz) < 60;

let app;
try {
  app = await launch(`${work}/data`, { args: ['--recordings', `${work}/rec`.replaceAll('/', '\\')] });
  const types = (await app.req('source.types')).types;
  const type = types.find((t) => t.category === 'playlist')?.id;
  check('the VLC source is offered when VLC is there', type === 'vlc_source', `${type}`);
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await app.req('scene.create', { name: 'vlc' });
  const sceneId = (await app.req('scene.list')).scenes.find((s) => s.name === 'vlc').id;
  await app.req('scene.select', { sceneId });
  const path = (f) => ({ value: `${media}/${f}`.replaceAll('/', '\\'), hidden: false, selected: false });
  const { sourceId } = await app.req('source.create', { sceneId, type, name: 'list', settings: { playlist: [path('a.mp4'), path('b.mp4')], loop: true, shuffle: false, playback_behavior: 'always_play' } });
  const info = () => app.req('source.media', { sourceId });
  const control = (action) => app.req('source.mediaControl', { sourceId, action });
  await sleep(500);
  // The list runs a (0-4 s), b (4-8 s), a again (loop).
  await control('restart');
  await app.req('recording.start');
  const t0 = Date.now();
  const mark = () => (Date.now() - t0) / 1000;
  await sleep(10500);
  check('it reports that it is playing', (await info()).state === 'playing', JSON.stringify(await info()));
  await control('next');
  await sleep(1500);
  const afterNext = mark();
  await control('previous');
  await sleep(1500);
  const afterPrevious = mark();
  await control('playPause');
  await sleep(5000);
  const paused = mark();
  const pausedAt = (await info()).timeMs;
  check('pause is reported', (await info()).state === 'paused', (await info()).state);
  await control('playPause');
  await control('stop');
  await sleep(1500);
  const stopped = mark();
  await app.req('recording.stop');
  await sleep(2500);
  const file = readdirSync(`${work}/rec`).map((n) => `${work}/rec/${n}`).find((p) => statSync(p).isFile());
  check('a recording was written', !!file, file);
  const first = at(file, 2);
  const second = at(file, 6);
  const again = at(file, 9.3);
  check('the first file is seen and heard', first.color === 'red' && tone(first, 440), JSON.stringify(first));
  check('the second file follows', second.color === 'blue' && tone(second, 1000), JSON.stringify(second));
  check('and the list starts over', again.color === 'red' && tone(again, 440), JSON.stringify(again));
  const n = at(file, afterNext - 0.8);
  const p = at(file, afterPrevious - 0.8);
  check('next moves to the other file', n.color === 'blue' && tone(n, 1000), JSON.stringify(n));
  check('previous moves back', p.color === 'red' && tone(p, 440), JSON.stringify(p));
  const silences = [...String(spawnSync(ffmpeg, ['-hide_banner', '-i', file, '-af', 'silencedetect=n=-45dB:d=0.3', '-f', 'null', '-']).stderr).matchAll(/silence_start: ([\d.]+)[\s\S]*?silence_duration: ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const q = at(file, paused - 2.5);
  check('pause is silent and holds the picture', q.hz === 0 && q.color !== 'black', `${JSON.stringify(q)} position ${pausedAt} silences ${JSON.stringify(silences)}`);
  const s = at(file, stopped - 0.8);
  check('stop leaves neither picture nor sound', s.color === 'black' && s.hz === 0, JSON.stringify(s));
  check('closes normally', (await app.quit()) === 0, `${app.exit}`);
  // The list is kept.
  app = await launch(`${work}/data`, {});
  const kept = (await app.req('source.getProperties', { sourceId })).properties.find((x) => x.name === 'playlist');
  check('the playlist is kept over a restart', kept?.value.length === 2, JSON.stringify(kept?.value));
  await app.quit();
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  purgeKeys(`${work}/data`);
  console.log(`CYCLE5_VLC passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
