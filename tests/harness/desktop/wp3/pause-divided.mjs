// Pausing a recording that uses half the frame rate. NVENC must keep writing video after resuming; x264 cannot
// resume (libobs waits for a frame time it never sees), so the pause is refused and the recording stops cleanly.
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
  const use = (encoder) => app.req('config.update', { kind: 'recordingPreset', id, data: { encoderMode: 'own', container: 'mkv', video: { encoder, rateControl: 'cbr', bitrateKbps: 4000, fpsDivisor: 2 } } });
  const kinds = (await app.req('engine.getState')).capabilities.videoEncoders.map((e) => e.kind);

  if (kinds.includes('nvenc')) {
    await use('nvenc');
    for (let n = 0; n < 4; n++) {
      const r = await app.req('recording.start');
      await sleep(1500 + n * 37);
      await app.req('recording.pause');
      await sleep(1000 + n * 29);
      await app.req('recording.resume');
      await sleep(3000);
      await app.req('recording.stop');
      const state = await idle();
      // about 4.5 s recorded at 30 fps; without a working resume there are about 45 frames
      const count = frames(r.path);
      check(`nvenc run ${n}: video continues after resume`, state === 'Idle' && count > 110, `${count} frames, ${state}`);
    }
  }

  await use('x264');
  const r = await app.req('recording.start');
  await sleep(1500);
  check('x264: the status says it cannot pause', (await recording()).canPause === false && (await recording()).pauseDivided === true);
  const refused = await app.raw('recording.pause');
  check('x264: pause is refused with its reason', !refused.ok && refused.error.message.startsWith('rec_pause_divided'), JSON.stringify(refused.error ?? {}));
  await sleep(1500);
  await app.req('recording.stop');
  const state = await idle();
  check('x264: the recording stops and has its video', state === 'Idle' && frames(r.path) > 60, `${frames(r.path)} frames, ${state}`);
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
