// Picture/sound offset and delay of a guest on air, for the call path (browser guest) and the relay path
// (outside program). Both send a white flash with a beep every 4 s; the recording is searched for them.
// Env: BS_PREVIEW, BS_FFMPEG_BIN. Usage: node sync.mjs <new workdir>
// BS_SYNC_RELAY_ONLY=1 skips the call path; BS_SYNC_RELAY_SETTINGS (JSON) overrides the relay input's settings.
// BS_SYNC_RECONNECTS=n then reopens the input n times while the sender runs steadily and measures each time.
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { launch, purgeKeys } from '../desktop/wp1/app.mjs';
import { browser, checker, FFMPEG, joinAs, sleep } from './lib.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const { check, done } = checker();
const data = `${work}/data`;
let app;
let page;
let sender;
const result = {};
const until = async (fn, ms = 30000) => {
  for (let t = 0; t < ms; t += 500) {
    if (await fn().catch(() => false)) return true;
    await sleep(500);
  }
  return false;
};
const click = (s) => app.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(s)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
const texts = (s) => app.evaluate(`[...document.querySelectorAll(${JSON.stringify(s)})].map((e) => e.textContent)`);
const value = (s) => app.evaluate(`document.querySelector(${JSON.stringify(s)})?.value ?? ''`);

/** Onsets (seconds in the file) of the guest's white frames, of the reference's and of loud sound. */
function onsets(file) {
  const video = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-vf', 'scale=8:8,fps=60', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 28 }).stdout;
  const audio = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '1000', '-af', 'highpass=f=100', '-f', 's16le', '-'], { maxBuffer: 1 << 28 }).stdout;
  const edges = (n, at, on) => {
    const out = [];
    let last = -1e9;
    for (let i = 0; i < n; i++) {
      if (!on(i)) continue;
      if (at(i) - last > 1) out.push(at(i));
      last = at(i);
    }
    return out;
  };
  return {
    // The guest sits at the top left of the canvas at its own size; the reference is the bottom right corner.
    flashes: edges(video.length / 64, (i) => i / 60, (i) => video[i * 64] > 180),
    marks: edges(video.length / 64, (i) => i / 60, (i) => video[i * 64 + 63] > 180),
    beeps: edges(audio.length / 2, (i) => i / 1000, (i) => Math.abs(audio.readInt16LE(i * 2)) > 1500),
  };
}
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

/**
 * Records for a while. The reference (a browser source of this PC) flashes when the clock is at 0 of every 4 s,
 * the guest sends its flash at 2 s; how much more than 2 s lies between them in the recording is the delay.
 */
async function measure(name, { sync = false, delay = false, seconds = 22 }) {
  await app.req('recording.start');
  await sleep(seconds * 1000);
  await app.req('recording.stop');
  await sleep(2500);
  const file = readdirSync(`${data}/recordings`).filter((f) => !f.endsWith('.png')).map((f) => `${data}/recordings/${f}`).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  const { flashes, marks, beeps } = onsets(file);
  const offsets = [];
  const delays = [];
  for (const f of flashes) {
    const beep = beeps.reduce((best, b) => (Math.abs(b - f) < Math.abs(best - f) ? b : best), 1e9);
    if (Math.abs(beep - f) < 1.5) offsets.push(Math.round((beep - f) * 1000));
    const mark = marks.filter((m) => m <= f - 1.5).at(-1);
    if (mark !== undefined && f - mark < 5.5) delays.push(Math.round((f - mark - 2) * 1000));
  }
  const out = { flashes: flashes.length, marks: marks.length, beeps: beeps.length, soundAfterPictureMs: offsets, medianOffsetMs: median(offsets), delayMs: delays, medianDelayMs: median(delays) };
  result[name] = out;
  console.log(`  ${name}: ${JSON.stringify(out)}`);
  if (sync) check(`${name}: picture and sound stay within 200 ms of each other`, offsets.length >= 3 && offsets.every((o) => Math.abs(o) <= 200), { offsets });
  if (delay) check(`${name}: the delay is measured`, delays.length >= 2, { delays });
}

const mark = createServer((_q, res) => {
  res.setHeader('content-type', 'text/html');
  res.end('<!doctype html><body style="margin:0;background:transparent"><div id="m" style="position:fixed;right:0;bottom:0;width:240px;height:135px"></div><script>setInterval(()=>{m.style.background=Date.now()%4000<250?"#fff":"transparent"},4)</script>');
});
await new Promise((r) => mark.listen(0, '127.0.0.1', r));

// The control: a browser source that flashes and beeps by itself, without any call. What it shows is what the
// engine's browser source does to picture against sound, whatever the page plays.
const control = createServer((_q, res) => {
  res.setHeader('content-type', 'text/html');
  res.end(`<!doctype html><body style="margin:0;background:#000"><script>
    const a = new AudioContext(), o = a.createOscillator(), g = a.createGain();
    o.frequency.value = 700; g.gain.value = 0; o.connect(g).connect(a.destination); o.start(); a.resume();
    let was = false;
    setInterval(() => { const p = Date.now() % 4000, on = p >= 1000 && p < 1250;
      if (on !== was) { was = on; g.gain.setValueAtTime(on ? 0.8 : 0, a.currentTime); document.body.style.background = on ? '#fff' : '#000'; } }, 4);
  </script>`);
});
await new Promise((r) => control.listen(0, '127.0.0.1', r));

// The browser guest's camera and microphone are replaced by a canvas and a tone this script switches.
const FAKE = `(() => {
  let made;
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (!made) {
      const canvas = document.createElement('canvas');
      canvas.width = 640; canvas.height = 360;
      const g = canvas.getContext('2d');
      const audio = new AudioContext({ sampleRate: 48000 });
      const tone = audio.createOscillator();
      tone.frequency.value = 700;
      const gain = audio.createGain();
      gain.gain.value = 0;
      const out = audio.createMediaStreamDestination();
      tone.connect(gain).connect(out);
      tone.start();
      let was = false;
      setInterval(() => {
        const phase = Date.now() % 4000;
        const on = phase >= 2000 && phase < 2250;
        if (on !== was) { was = on; gain.gain.setValueAtTime(on ? 0.8 : 0, audio.currentTime); }
        g.fillStyle = on ? '#ffffff' : '#101010';
        g.fillRect(0, 0, 640, 360);
      }, 8);
      await audio.resume();
      made = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...out.stream.getAudioTracks()]);
    }
    const kinds = [c.video && 'video', c.audio && 'audio'].filter(Boolean);
    return new MediaStream(made.getTracks().filter((t) => kinds.includes(t.kind)).map((t) => t.clone()));
  };
})()`;

try {
  app = await launch(data, { port: 9223 });
  // Only the guest is seen and heard: everything else in the scene is hidden or muted.
  const state = await app.req('engine.getState');
  for (const c of state.audio.channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const before = await app.req('source.list');
  for (const i of before.items) await app.req('source.setVisible', { sceneId: before.sceneId, itemId: i.itemId, visible: false });
  await app.req('source.create', { sceneId: before.sceneId, type: 'browser_source', name: '기준 표시', settings: { url: `http://127.0.0.1:${mark.address().port}/`, width: 1920, height: 1080 } });
  await app.evaluate(`(async () => {
    for (const b of document.querySelectorAll('.topbar__menus button')) {
      b.click(); await new Promise((r) => setTimeout(r, 200));
      const item = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.includes('합동 방송'));
      if (item) { item.click(); return; }
      b.click(); await new Promise((r) => setTimeout(r, 100));
    } })()`);
  await until(() => click('[data-testid=collab-create]'));
  check('the room opens', await until(async () => (await texts('[data-testid=collab-call]'))[0]?.includes('연결됨')), await texts('[data-testid=collab-error]'));
  const invite = await value('[data-testid=collab-invite]');

  const receiving = async () => (await texts('[data-testid=collab-guest-feed]')).some((t) => t.includes('수신 중'));
  {
    const { sourceId } = await app.req('source.create', { sceneId: before.sceneId, type: 'browser_source', name: '대조 소스', settings: { url: `http://127.0.0.1:${control.address().port}/`, width: 1280, height: 720, reroute_audio: true } });
    await sleep(5000);
    await measure('local browser source', { sync: true });
    const item = (await app.req('source.list')).items.find((i) => i.sourceId === sourceId);
    await app.req('source.setVisible', { sceneId: before.sceneId, itemId: item.itemId, visible: false });
    await app.req('audio.setMuted', { id: sourceId, muted: true });
  }
  const relayOnly = process.env.BS_SYNC_RELAY_ONLY === '1';
  if (!relayOnly) {
  page = await browser(work, 2, 'about:blank');
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE });
  await page.navigate(invite);
  await joinAs(page, '동기');
  if (!(await until(() => click('[data-testid=collab-approve]')))) throw new Error('no request');
  check('the browser guest arrives', await until(receiving, 60000));
  await sleep(6000);
  await measure('call', { sync: true, delay: true });
  await page.close();
  page = undefined;
  await until(async () => click('[data-testid=collab-guest] button.ui-btn--danger'), 3000);
  }

  const outside = await browser(work, 3, invite);
  page = outside;
  await joinAs(outside, '외부', { external: true });
  if (!(await until(() => click('[data-testid=collab-approve]')))) throw new Error('no request');
  await outside.until(`document.querySelectorAll('.addresses input').length === 4`);
  const srt = await outside.evaluate(`document.querySelector('.addresses input').value`);
  // Two sendings: stream time for picture against sound (the two are made together), then the clock of this PC
  // as the picture's time for the delay (the sound cannot be stamped that way, so it is not compared there).
  const send = (video, audio) => spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', video, '-re', '-f', 'lavfi', '-i', audio,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', process.env.BS_SYNC_GOP ?? '60', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-f', 'mpegts', srt], { stdio: 'ignore' });
  const tone = "sine=frequency=700:sample_rate=48000,volume='if(lt(mod(t,4),0.25),4,0)':eval=frame";
  sender = send("color=c=black:s=1280x720:r=60,drawbox=c=white:t=fill:enable='lt(mod(t,4),0.25)'", tone);
  check('the outside program arrives', await until(receiving, 60000));
  if (process.env.BS_SYNC_RELAY_SETTINGS) {
    const relay = (await app.req('source.list')).items.find((i) => i.type?.startsWith('ffmpeg_source') && !before.items.some((b) => b.itemId === i.itemId));
    await app.req('source.setProperties', { sourceId: relay.sourceId, settings: JSON.parse(process.env.BS_SYNC_RELAY_SETTINGS) }, 20000);
  }
  await sleep(8000);
  await measure('relay', { sync: true });
  sender.kill();
  await sleep(6000);
  sender = send("color=c=black:s=1280x720:r=60,setpts=RTCTIME/(TB*1000000),drawbox=c=white:t=fill:enable='between(mod(t,4),2,2.249)',setpts=PTS-STARTPTS", tone);
  check('it arrives again', await until(receiving, 60000));
  await sleep(6000);
  await measure('relay delay', { delay: true });
  // The sender has long been steady here: what is left after reopening is the receiving side alone.
  const again = Number(process.env.BS_SYNC_RECONNECTS ?? 0);
  for (let n = 1; n <= again; n++) {
    const relay = (await app.req('source.list')).items.find((i) => i.type?.startsWith('ffmpeg_source') && !before.items.some((b) => b.itemId === i.itemId));
    await app.req('source.setProperties', { sourceId: relay.sourceId, settings: { reconnect_delay_sec: 1 + (n % 2) } }, 20000);
    await sleep(8000);
    await measure(`reopened ${n}`, { delay: true, seconds: 14 });
  }
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  sender?.kill();
  mark.closeAllConnections();
  mark.close();
  control.closeAllConnections();
  control.close();
  await page?.close().catch(() => undefined);
  if (app) check('the program exits cleanly', (await app.quit()) === 0, app.exit);
  purgeKeys(data);
  writeFileSync(`${work}/result.json`, JSON.stringify(result, null, 2));
  process.exit(done('COLLAB_SYNC') ? 1 : 0);
}
