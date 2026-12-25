// WP3 abnormal exit and recovery. Kills only the app this test started, while it records and streams to a local
// server, then starts it again on the same data folder and checks settings, scene and the recording file.
// Usage: node crash.mjs <new workdir>      Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { launch, startServer, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
if (existsSync(work)) throw new Error(`${work} has been used: give a new folder`);
mkdirSync(work, { recursive: true });
let checks = 0;
let failed = 0;
const check = (ok, name, detail = '') => {
  checks++;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};
const probe = (file) => {
  const p = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-hide_banner', '-i', file, '-map', '0:v:0', '-f', 'null', '-'], { encoding: 'utf8' });
  const frames = Number([...p.stderr.matchAll(/frame=\s*(\d+)/g)].at(-1)?.[1] ?? 0);
  return { code: p.status, frames };
};

const server = startServer(0);
try {
  await sleep(1500);
  for (const container of ['mkv', 'mp4', 'fragmented_mp4']) {
    const data = `${work}/data-${container}`;
    let app = await launch(data);
    const preset = (await app.req('config.list')).items.recordingPreset[0];
    await app.req('config.update', { kind: 'recordingPreset', id: preset.id, data: { container, autoRemux: false } });
    const made = await app.req('scene.create', { name: 'crash-scene' });
    const sceneId = made.sceneId ?? (await app.req('scene.list')).scenes.find((s) => s.name === 'crash-scene').id;
    await app.req('scene.select', { sceneId });
    const type = (await app.req('source.types')).types.find((t) => t.category === 'color').id;
    await app.req('source.create', { sceneId, type, name: 'crash-color', settings: { width: 800, height: 600 } });
    const out = (await app.req('output.list')).outputs.find((o) => o.name.startsWith('Local A'));
    const rec = await app.req('recording.start');
    await app.req('output.start', { id: out.id });
    await sleep(15000);
    const before = (await app.req('output.list')).outputs.find((o) => o.id === out.id).state;
    check(before === 'Streaming', `${container}: streaming before the kill`, before);
    app.proc.kill(); // our own test app
    for (let i = 0; i < 40 && app.exit === null; i++) await sleep(250);
    await sleep(2000);
    const size = existsSync(rec.path) ? statSync(rec.path).size : 0;
    const video = size ? probe(rec.path) : { code: -1, frames: 0 };
    // 15 s at 60 fps; a hybrid or plain container may lose the tail, a few seconds at most.
    check(video.code === 0 && video.frames > 600, `${container}: recording playable after the kill`, `${size} bytes, ${video.frames} frames, ffmpeg ${video.code}`);

    app = await launch(data);
    const info = await app.req('diag.crashInfo');
    check(info.unclean === true, `${container}: the next start reports the unclean exit`, JSON.stringify({ unclean: info.unclean, dumps: info.dumps }));
    const scenes = (await app.req('scene.list')).scenes;
    const kept = scenes.find((s) => s.name === 'crash-scene');
    check(Boolean(kept), `${container}: scene kept`);
    if (kept) {
      const items = (await app.req('source.list', { sceneId: kept.id })).items;
      check(items.some((i) => i.name === 'crash-color'), `${container}: source kept`, items.map((i) => i.name).join(','));
    }
    check((await app.req('config.list')).items.recordingPreset[0].container === container, `${container}: setting kept`);
    const again = await app.req('recording.start');
    await sleep(5000);
    await app.req('recording.stop');
    await sleep(3000);
    check(existsSync(again.path) && probe(again.path).frames > 200, `${container}: records again after recovery`);
    check((await app.quit()) === 0, `${container}: clean exit after recovery`);
    purgeKeys(data);
  }
} finally {
  server.kill();
}
console.log(`${checks - failed}/${checks} passed`);
process.exit(failed ? 1 : 0);
