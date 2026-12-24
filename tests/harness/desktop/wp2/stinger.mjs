// Stinger transition: does the video really cover every switch, also the one made right after the file
// was chosen? Each run is a new process. Frames of a recording are checked, not the command results.
// Usage: node stinger.mjs <new workdir> [runs=8]   Env: BS_PREVIEW, BS_FFMPEG_BIN, STINGER_SWITCHES (per run, 4)
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2];
const runs = Number(process.argv[3] ?? 8);
const ffmpeg = (...args) => {
  const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', ...args], { maxBuffer: 256 << 20 });
  if (p.status !== 0) throw new Error(`ffmpeg ${args.join(' ')}: ${p.stderr}`);
  return p.stdout;
};
/** Colour of every frame: 'r' red, 'b' blue, 'g' green (the stinger), '?' anything else. */
const colours = (file) => {
  const raw = ffmpeg('-i', file, '-vf', 'scale=8:8', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-');
  let out = '';
  for (let i = 0; i < raw.length; i += 8 * 8 * 3) {
    const [r, g, b] = [0, 1, 2].map((c) => raw[i + (4 * 8 + 4) * 3 + c] > 140);
    out += r && !g && !b ? 'r' : g && !r && !b ? 'g' : b && !r && !g ? 'b' : '?';
  }
  return out;
};
const summary = (s) => (s.match(/(.)\1*/g) ?? []).map((x) => `${x[0]}${x.length}`).join(' ');

mkdirSync(`${work}/media`, { recursive: true });
const m = `${work}/media`.replaceAll('\\', '/');
ffmpeg('-f', 'lavfi', '-i', 'color=lime:s=1920x1080:r=30:d=1.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', `${m}/stinger.mp4`);
for (const c of ['red', 'blue']) ffmpeg('-f', 'lavfi', '-i', `color=${c}:s=1920x1080`, '-frames:v', '1', `${m}/${c}.png`);

let failed = 0;
let switches = 0;
for (let run = 1; run <= runs; run++) {
  const data = `${work}/run${run}`;
  let app;
  const results = [];
  try {
    app = await launch(data);
    const scene = async (name, file) => {
      const id = (await app.req('scene.create', { name })).sceneId ?? (await app.req('scene.list')).scenes.find((s) => s.name === name).id;
      const type = (await app.req('source.types')).types.find((t) => t.category === 'image').id;
      await app.req('source.create', { sceneId: id, type, name: `img-${name}`, settings: { file: `${m}/${file}.png` } });
      return id;
    };
    const red = await scene('red', 'red');
    const blue = await scene('blue', 'blue');
    await app.req('scene.select', { sceneId: red });
    await sleep(800);
    // The first switch is made as soon as the commands return, while a recording is already running.
    const shoot = async (during) => {
      const { path } = await app.req('recording.start');
      for (let i = 0; i < 60 && (await app.req('output.list')).recording.state !== 'Streaming'; i++) await sleep(100);
      await sleep(400);
      await during();
      await sleep(2500);
      await app.req('recording.stop');
      for (let i = 0; i < 60 && (await app.req('output.list')).recording.state !== 'Idle'; i++) await sleep(100);
      await sleep(400);
      return colours(path);
    };
    const choose = async () => {
      await app.req('transition.set', { type: 'obs_stinger_transition', durationMs: 600 });
      await app.req('transition.setProperties', { settings: { path: `${m}/stinger.mp4`, transition_point: 750 } });
    };
    for (const [to, from, mark, before] of [[blue, 'r', 'b', choose], [red, 'b', 'r'], [blue, 'r', 'b'], [red, 'b', 'r']].slice(0, Number(process.env.STINGER_SWITCHES ?? 4))) {
      const c = await shoot(async () => {
        if (before) await before();
        await app.req('scene.select', { sceneId: to });
      });
      // covered: old picture, the video for about half of its length or more, then the new picture; the video
      // comes in before the switch point (750 ms) and leaves at its own end (1.5 s)
      const match = new RegExp(`^${from}+\\??(g{30,})\\??${mark}+$`).exec(c);
      switches++;
      if (!match) failed++;
      results.push(match ? `ok(${match[1].length}f)` : `FAIL(${summary(c)})`);
    }
  } catch (e) {
    failed++;
    results.push(`ERROR ${e.message}`);
  } finally {
    if (app) await app.quit().catch(() => app.proc.kill());
    purgeKeys(data);
  }
  let diag = '';
  if (results.some((r) => !r.startsWith('ok')))
    diag = `\n${readFileSync(`${data}/logs/desktop.log`, 'utf8').split('\n').filter((l) => /stinger|scene select|\(Stinger\)/.test(l)).map((l) => `      ${l.slice(10, 150)}`).join('\n')}`;
  console.log(`run ${run}: ${results.join(' ')}${diag}`);
  if (results.every((r) => r.startsWith('ok'))) rmSync(`${data}/recordings`, { recursive: true, force: true }); // keep only failures' videos
}
console.log(`STINGER switches=${switches} failed=${failed} runs=${runs}`);
process.exit(failed ? 1 : 0);
