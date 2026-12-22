// WP1 capture and source checks. Captures ONLY windows this script creates (ffplay test patterns).
// The display capture runs while our full-screen pattern covers monitor 2; frames are machine-checked first
// and deleted unseen if anything else is in them.
// Usage: node capture.mjs <workdir> [second monitor x, default 2560]
import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { launch, win, sleep, purgeKeys, PREVIEW } from './app.mjs';

const work = process.argv[2];
const X2 = Number(process.argv[3] ?? 2560);
const data = `${work}/data`;
const bin = process.env.BS_FFMPEG_BIN;
const TITLE = 'BS-CAPTURE-TEST';
const own = [];
const pattern = (extra) => {
  const p = spawn(`${bin}/ffplay.exe`, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x00C000:size=1280x720:rate=30', '-window_title', TITLE, ...extra], { stdio: 'ignore' });
  own.push(p);
  return p;
};
/** Share of pixels of a frame that are close to the pattern green. */
const greenShare = (file) => {
  const r = spawnSync(`${bin}/ffmpeg.exe`, ['-hide_banner', '-loglevel', 'error', '-ss', '2', '-i', file, '-frames:v', '1', '-vf', 'scale=192:108', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 22 });
  const b = r.stdout;
  let n = 0;
  for (let i = 0; i + 2 < b.length; i += 3) if (b[i] < 60 && b[i + 1] > 150 && b[i + 2] < 60) n++;
  return b.length ? n / (b.length / 3) : -1;
};
let app;
try {
  app = await launch(data);
  await sleep(2000);
  const devices = await app.req('audio.devices');
  console.log(`audio devices: inputs=${devices.inputs.length} outputs=${devices.outputs.length} monitoring=${devices.monitoring.length} processCapture=${devices.processCapture}`);
  console.log('audio names', JSON.stringify({ in: devices.inputs.map((d) => d.name), out: devices.outputs.map((d) => d.name) }));
  console.log('source types', JSON.stringify((await app.req('source.types')).types.map((t) => `${t.id}${t.available ? '' : '(unavailable)'}`)));

  const prop = async (sourceId, name) => (await app.req('source.getProperties', { sourceId })).properties.find((p) => p.name === name);
  const run = async (label, type, settings, pick, { record = true, fit = true } = {}) => {
    const { sceneId } = await app.req('scene.create', { name: `wp1-${label}` });
    await app.req('scene.select', { sceneId });
    const made = await app.raw('source.create', { sceneId, type, name: `wp1-${label}`, settings });
    if (!made.ok) {
      console.log(`${label}: create refused ${JSON.stringify(made.error)}`);
      return;
    }
    const { sourceId, itemId } = made.result;
    if (pick) {
      const p = await prop(sourceId, pick.name);
      const item = p?.items?.find((i) => pick.match(i));
      console.log(`${label}: ${pick.name} options=${p?.items?.length ?? 0} matched=${!!item}`);
      // Only our own entries (or monitor names) are printed: other window titles are private.
      if (!item) console.log('  shown:', JSON.stringify((p?.items ?? []).filter((i) => pick.name === 'monitor_id' || /ffplay|BS-CAPTURE/i.test(`${i.label}${i.value}`))));
      if (!item) return;
      await app.req('source.setProperties', { sourceId, settings: { [pick.name]: item.value, ...(pick.also ?? {}) } });
    }
    await sleep(2500);
    const t = await app.req('source.getTransform', { sceneId, itemId });
    console.log(`${label}: source size ${t.sourceWidth}x${t.sourceHeight}`);
    if (fit) await app.raw('source.transformAction', { sceneId, itemId, action: 'fit' });
    if (!record) return;
    const rec = await app.req('recording.start');
    await sleep(3500);
    await app.req('recording.stop');
    for (let i = 0; i < 40 && (await app.req('output.list')).recording.state !== 'Idle'; i++) await sleep(250);
    const share = greenShare(rec.path);
    console.log(`${label}: recorded frame pattern share ${(share * 100).toFixed(0)}% -> ${share > 0.6 ? 'PASS' : 'FAIL'}`);
    if (label === 'display' && share <= 0.9) {
      rmSync(rec.path, { force: true });
      console.log('display: recording removed (not only our pattern)');
    }
  };

  // window capture and game capture of our own pattern window
  const windowed = pattern(['-left', '300', '-top', '200']);
  await sleep(2500);
  const ours = { match: (i) => String(i.label).includes(TITLE) };
  await run('window', 'window_capture', {}, { name: 'window', ...ours });
  await run('game', 'game_capture', { capture_mode: 'window' }, { name: 'window', ...ours });
  windowed.kill();
  await sleep(800);

  // display capture: our pattern covers monitor 2 completely
  const full = pattern(['-noborder', '-alwaysontop', '-left', String(X2), '-top', '0', '-x', '2560', '-y', '1440']);
  await sleep(2500);
  await run('display', 'monitor_capture', {}, { name: 'monitor_id', match: (i) => String(i.label).includes(`@ ${X2},`) });
  full.kill();

  // file based sources
  await run('image', 'image_source', { file: `${PREVIEW}/assets/test-pattern.png` }, null, { record: false, fit: false });
  const clip = `${work}/clip.mp4`;
  spawnSync(`${bin}/ffmpeg.exe`, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x00C000:size=640x360:rate=30', '-t', '8', '-pix_fmt', 'yuv420p', clip]);
  await run('media', 'ffmpeg_source', { is_local_file: true, local_file: clip, looping: true });
  await run('text', 'text_gdiplus_v3', { text: '온프레임 WP1 텍스트' }, null, { record: false, fit: false });
  await run('browser', 'browser_source', { url: 'data:text/html,<body style="margin:0;background:rgb(0,192,0)"></body>', width: 1280, height: 720 });
  win(app.pid, 'shot', win(app.pid, 'list').find((w) => w.class === 'BroadcastStudioMainWindow').hwnd, `${work}/sources.png`);
  console.log('exit', await app.quit());
} catch (e) {
  console.log('ERROR', e.stack);
  app?.proc.kill();
} finally {
  own.forEach((p) => p.kill());
  purgeKeys(data);
}
