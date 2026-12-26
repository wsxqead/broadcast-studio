// Pausing a recording that uses a divided frame rate. Every encoder kind must keep writing video after
// resuming, at several pause moments (needs the libobs pause patch, patches/obs-33.0.3), and sound and picture
// must end together after several pauses.
// Usage: node pause-divided.mjs <new workdir>   Env: BS_PREVIEW, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const frames = (file) => Number(spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-count_packets', '-select_streams', 'v', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout.trim().replace(',', ''));

let app;
try {
  app = await launch(`${work}/data`);
  const id = (await app.req('config.list')).items.recordingPreset[0].id;
  const recording = async () => (await app.req('output.list')).recording;
  const idle = async () => {
    for (let i = 0; i < 60 && (await recording()).state !== 'Idle'; i++) await sleep(200);
    const state = (await recording()).state;
    await sleep(1200); // the finished session is released in the background
    return state;
  };
  const use = (encoder, fpsDivisor) => app.req('config.update', { kind: 'recordingPreset', id, data: { encoderMode: 'own', container: 'mkv', video: { encoder, rateControl: 'cbr', bitrateKbps: 4000, fpsDivisor } } });
  const kinds = (await app.req('engine.getState')).capabilities.videoEncoders.map((e) => e.kind);
  const times = (file, stream) => {
    const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-select_streams', stream, '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file], { encoding: 'utf8', maxBuffer: 64 << 20 });
    return p.stdout.split(/\r?\n/).map((l) => Number.parseFloat(l)).filter(Number.isFinite).sort((x, y) => x - y);
  };
  // At stop the encoder's last reference frame is written without the frames that come before it in display order,
  // which leaves a hole of a few frame intervals at the very end (also without any pause). It is taken out here.
  const tail = (file, fps) => {
    const v = times(file, 'v');
    let hole = 0;
    for (let i = v.length - 1; i > v.length - 4 && i > 0; i--) hole += Math.max(0, v[i] - v[i - 1] - 1 / fps);
    return { end: v.at(-1) - hole, hole };
  };
  const skewOf = (file, fps) => tail(file, fps).end - times(file, 'a').at(-1);
  const ms = (x) => `${(x * 1000).toFixed(0)} ms`;
  for (const [encoder, divisor] of [['nvenc', 2], ['nvenc', 3], ['nvenc', 4], ['x264', 2], ['x264', 3], ['x264', 4]]) {
    if (!kinds.includes(encoder)) continue;
    await use(encoder, divisor);
    const fps = 60 / divisor;
    for (let n = 0; n < 3; n++) {
      const r = await app.req('recording.start');
      await sleep(1500 + n * 17);
      await app.req('recording.pause');
      await sleep(1000 + n * 29);
      await app.req('recording.resume');
      await sleep(3000);
      await app.req('recording.stop');
      const state = await idle();
      // about 4.5 s recorded; without a working resume there are about 1.5 s of frames
      const count = frames(r.path);
      check(`${encoder} /${divisor} run ${n}: video continues after resume`, state === 'Idle' && count > 3.6 * fps, `${count} frames, ${state}`);
    }
    const plain = await app.req('recording.start');
    await sleep(3000);
    await app.req('recording.stop');
    await idle();
    console.log(`     ${encoder} /${divisor} without pause: video - audio = ${ms(skewOf(plain.path, fps))}, end hole ${ms(tail(plain.path, fps).hole)}`);
    // Paused as early as it is accepted: the encoder may not have had a frame yet.
    const early = await app.req('recording.start');
    for (let i = 0; i < 100 && (await app.raw('recording.pause')).ok === false; i++) await sleep(10);
    await sleep(500);
    await app.req('recording.resume');
    await sleep(3000);
    await app.req('recording.stop');
    const after = await idle();
    check(`${encoder} /${divisor}: pause right after start, video continues`, after === 'Idle' && frames(early.path) > 2.2 * fps, `${frames(early.path)} frames, ${after}`);
    const r = await app.req('recording.start');
    for (let n = 0; n < 6; n++) {
      await sleep(700 + n * 13);
      await app.req('recording.pause');
      await sleep(300 + n * 7);
      await app.req('recording.resume');
    }
    await sleep(1500);
    await app.req('recording.stop');
    await idle();
    const skew = skewOf(r.path, fps);
    check(`${encoder} /${divisor}: sound and picture end together after 6 pauses`, Math.abs(skew) < 0.12, `video - audio = ${ms(skew)}`);
    // Resume and stop asked for at once: the pause window must not come out empty (sound would stay blocked).
    const q = await app.req('recording.start');
    await sleep(1000);
    for (let n = 0; n < 8; n++) {
      await app.req('recording.pause');
      await app.req('recording.resume');
      await sleep(350 + n * 11);
    }
    await sleep(2000);
    await app.req('recording.stop');
    const quick = await idle();
    const audio = quick === 'Idle' ? times(q.path, 'a').at(-1) : 0;
    const off = quick === 'Idle' ? skewOf(q.path, fps) : NaN;
    check(`${encoder} /${divisor}: immediate resume keeps sound and picture`, quick === 'Idle' && audio > 4 && Math.abs(off) < 0.12, `${quick}, audio ${audio.toFixed(1)} s, video - audio = ${ms(off)}`);
    const s = await app.req('recording.start');
    await sleep(1500);
    await app.req('recording.pause');
    await app.req('recording.stop');
    const stopped = await idle();
    check(`${encoder} /${divisor}: stop right after pause finishes`, stopped === 'Idle' && frames(s.path) > 0, stopped);
  }
} catch (e) {
  fail++;
  console.log(`FAIL run: ${e.stack ?? e}`);
} finally {
  if (app) {
    check('the program exits normally', (await app.quit()) === 0);
    purgeKeys(`${work}/data`);
  }
}
console.log(`PAUSEDIV passed=${pass}/${pass + fail}`);
process.exit(fail ? 1 : 0);
