// WP1 encoder matrix: short recording per recording encoder, short local stream per stream encoder.
// Usage: node encoders.mjs <workdir>   Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { launch, startServer, sleep, purgeKeys } from './app.mjs';

const work = process.argv[2];
const data = `${work}/data`;
const probe = (f) => spawnSync(`${process.env.BS_FFMPEG_BIN}/ffprobe.exe`, ['-v', 'error', '-count_packets', '-show_entries', 'stream=codec_name,profile,width,height,nb_read_packets', '-of', 'compact=p=0', f], { encoding: 'utf8' }).stdout.trim().replace(/\r?\n/g, ' ; ');
let server;
let app;
try {
  server = startServer(0);
  app = await launch(data);
  await sleep(2000);
  const active = async () => {
    const c = await app.req('config.list');
    const prof = c.items.profile.find((p) => p.id === c.activeProfileId);
    return { c, prof, rec: c.items.recordingPreset.find((r) => r.id === prof.recordingPresetId) };
  };
  const state = async () => app.req('output.list');
  const idle = async () => {
    for (let i = 0; i < 80; i++) {
      const l = await state();
      if (l.recording?.state === 'Idle' && l.outputs.every((o) => o.state === 'Idle')) return;
      await sleep(500);
    }
  };
  console.log('capabilities', JSON.stringify((await app.req('engine.getState')).capabilities.videoEncoders.map((e) => e.id)));
  for (const encoder of ['nvenc', 'hevc', 'x264', 'av1']) {
    const { rec } = await active();
    const r = await app.raw('config.update', { kind: 'recordingPreset', id: rec.id, data: { video: { ...rec.video, encoder } } });
    if (!r.ok) {
      console.log(`REC ${encoder}: refused ${JSON.stringify(r.error)}`);
      continue;
    }
    await sleep(500);
    const started = await app.raw('recording.start');
    if (!started.ok) {
      console.log(`REC ${encoder}: start failed ${JSON.stringify(started.error)}`);
      continue;
    }
    await sleep(5000);
    const live = (await state()).recording;
    await app.req('recording.stop');
    await idle();
    console.log(`REC ${encoder}: encoder="${live.encoderName}" dropped=${live.droppedFrames} :: ${probe(started.result.path)}`);
  }
  for (const encoder of ['x264', 'nvenc']) {
    const { c } = await active();
    const list = await state();
    const out = list.outputs.find((o) => o.name.startsWith('Local A'));
    const preset = c.items.streamPreset.find((p) => p.name === out.name) ?? c.items.streamPreset[0];
    await app.req('config.update', { kind: 'streamPreset', id: preset.id, data: { video: { ...preset.video, encoder, encoderMode: 'own' } } });
    await sleep(800);
    await app.req('output.start', { id: out.id });
    await sleep(6000);
    const pulled = `${work}/pulled-${encoder}.flv`;
    spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-hide_banner', '-loglevel', 'error', '-y', '-i', 'rtmp://127.0.0.1:1935/live/bs-ms-A', '-t', '4', '-c', 'copy', pulled], { timeout: 30000 });
    const o = (await state()).outputs.find((x) => x.id === out.id);
    await app.req('output.stop', { id: out.id });
    await idle();
    console.log(`STREAM ${encoder}: state=${o.state} kbps=${Math.round(o.kbps)} dropped=${o.droppedFrames} :: ${probe(pulled)}`);
  }
  console.log('exit', await app.quit());
} catch (e) {
  console.log('ERROR', e.stack);
  app?.proc.kill();
} finally {
  server?.kill();
  purgeKeys(data);
}
