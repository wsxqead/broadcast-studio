// Guests who send their picture with another broadcast program: relay SRT / RTMP / WHIP and a direct SRT
// input, the call beside it, reconnects, and that no address with a password reaches a settings or log file.
// Env: BS_PREVIEW, BS_FFMPEG_BIN. Usage: node external.mjs <new workdir>
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { launch, purgeKeys } from '../desktop/wp1/app.mjs';
import { browser, checker, collabServer, FFMPEG, joinAs, sleep, TONES } from './lib.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const { check, done } = checker();
const data = `${work}/data`;
const PASSPHRASE = 'onframe-test-passphrase-41';
const pages = [];
const senders = [];
let server;
let app;

const until = async (fn, ms = 20000) => {
  for (let t = 0; t < ms; t += 400) {
    if (await fn().catch(() => false)) return true;
    await sleep(400);
  }
  return false;
};
const click = (selector) => app.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.click(); return true; })()`);
const texts = (s) => app.evaluate(`[...document.querySelectorAll(${JSON.stringify(s)})].map((e) => e.textContent)`);
const type = (selector, value) =>
  app.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); const proto = e.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(e, ${JSON.stringify(String(value))});
    e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
const openPanel = () => app.evaluate(`(async () => {
  for (const b of document.querySelectorAll('.topbar__menus button')) {
    b.click(); await new Promise((r) => setTimeout(r, 200));
    const item = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.includes('합동 방송'));
    if (item) { item.click(); return true; }
    b.click(); await new Promise((r) => setTimeout(r, 100));
  }
  return false; })()`);

/** An outside program: a plain colour and a tone, H.264 + AAC. */
function send(colour, tone, format, url) {
  const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', `color=c=${colour}:s=1280x720:r=30`, '-re', '-f', 'lavfi', '-i', `sine=frequency=${tone}:sample_rate=48000`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-f', format, url], { stdio: 'ignore' });
  senders.push(p);
  return p;
}
const source = async (name) => (await app.req('source.listAll')).sources.find((s) => s.name === name);
const receiving = async (id) => (await app.req('collab.sourceState', { sources: [{ id, restart: false }] })).sources[0];
const feed = async () => (await texts('[data-testid=collab-guest-feed]')).join(' / ');
function level(file, frequency) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-i', file, '-vn', '-af', `bandpass=f=${frequency}:width_type=h:w=30,volumedetect`, '-f', 'null', '-'], { encoding: 'utf8' });
  return Number(/mean_volume: (-?[\d.]+)/.exec(r.stderr)?.[1] ?? -200);
}
async function record(seconds) {
  await app.req('recording.start');
  await sleep(seconds * 1000);
  await app.req('recording.stop');
  await sleep(2500);
  const dir = `${data}/recordings`;
  return readdirSync(dir).filter((f) => !f.endsWith('.png')).map((f) => `${dir}/${f}`).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}
/** Every text file the program wrote, as one string per file. */
function written(dir = data, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!/webview|WebView2|recordings|cef|Cache|plugin_config|obs-browser/i.test(entry.name)) written(path, out);
    } else if (/\.(json|log|txt|bak|prev|ini)$/.test(entry.name)) out.push([path, readFileSync(path, 'utf8')]);
  }
  return out;
}

try {
  server = await collabServer(work);
  app = await launch(data, { port: 9223 });
  await app.req('collab.set', { mode: 'remote', serverUrl: server.cfg.publicUrl, hostKey: server.cfg.secrets.hostKey });
  await openPanel();
  await until(() => click('[data-testid=collab-create]:not([disabled])'));
  await until(async () => (await texts('[data-testid=collab-call]'))[0]?.includes('연결됨'));
  const room = (await server.host('GET', '/rooms')).rooms[0];

  const guest = await browser(work, 0, room.inviteUrl);
  pages.push(guest);
  await joinAs(guest, '외부', { external: true });
  await until(() => click('[data-testid=collab-approve]'));
  check('the outside-program guest gets addresses in the browser', await guest.until(`document.querySelectorAll('.addresses input').length === 4`));
  const [srt, rtmp, whip, token] = await guest.evaluate(`[...document.querySelectorAll('.addresses input')].map((e) => e.value)`);
  check('the host gets a relay input and a talk source for them', await until(async () => (await source('합동 게스트 1')) && (await source('합동 통화 1')), 30000), (await app.req('source.listAll')).sources.map((s) => s.name));
  const main = await source('합동 게스트 1');
  check('nothing is reported as arriving before they send', !(await receiving(main.id)).receiving);

  // Relay over SRT, with two disconnects and two returns.
  const cycle = async (label, sender) => {
    const t0 = Date.now();
    const arrived = await until(async () => (await receiving(main.id)).receiving && (await feed()).includes('수신 중'), 30000);
    check(`${label}: picture arrives`, arrived, { seconds: (Date.now() - t0) / 1000, state: await feed() });
    await sleep(3000);
    sender.kill();
    const t1 = Date.now();
    check(`${label}: and is reported gone when the sender stops`, await until(async () => (await feed()).includes('수신 없음'), 20000), { seconds: (Date.now() - t1) / 1000 });
    await sleep(8000); // the input is opened again for the next caller
  };
  await cycle('relay SRT 1st', send('magenta', 1500, 'mpegts', srt));
  await cycle('relay SRT 2nd', send('magenta', 1500, 'mpegts', srt));
  await cycle('relay RTMP', send('magenta', 1500, 'flv', rtmp));

  // WHIP, the way OBS sends it (H.264 + Opus), from the fake camera of a browser.
  const sender = await browser(work, 6, `${server.cfg.publicUrl}/join#x`);
  pages.push(sender);
  await sender.until(`document.readyState === 'complete'`);
  const posted = await sender.evaluate(`(async () => {
    const media = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 }, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    const pc = new RTCPeerConnection();
    for (const t of media.getTracks()) pc.addTransceiver(t, { direction: 'sendonly' });
    const codecs = RTCRtpSender.getCapabilities('video').codecs.filter((c) => c.mimeType === 'video/H264');
    pc.getTransceivers()[media.getTracks().findIndex((t) => t.kind === 'video')].setCodecPreferences(codecs);
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((r) => { if (pc.iceGatheringState === 'complete') r(); pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && r(); setTimeout(r, 3000); });
    const res = await fetch(${JSON.stringify(whip)}, { method: 'POST', headers: { 'content-type': 'application/sdp', authorization: 'Bearer ' + ${JSON.stringify(token)} }, body: pc.localDescription.sdp });
    if (res.status !== 201) return res.status + ' ' + await res.text();
    await pc.setRemoteDescription({ type: 'answer', sdp: await res.text() });
    window.__pc = pc; return 'sent'; })()`).catch((e) => e.message);
  check('WHIP: the relay accepts the offer', posted === 'sent', posted);
  check('WHIP: picture arrives', await until(async () => (await receiving(main.id)).receiving, 30000), await receiving(main.id));

  // What goes on air is the program's sound; the talk voice of the same person is not.
  await sender.close();
  await until(async () => !(await receiving(main.id)).receiving, 20000);
  await sleep(8000);
  const live = send('magenta', 1500, 'mpegts', srt);
  await until(async () => (await receiving(main.id)).receiving, 30000);
  // The test template's own tone off, so only guests can be heard.
  const tone = (await app.req('engine.getState')).audio.channels.find((c) => c.name === '테스트 톤');
  await app.req('audio.setMuted', { id: tone.id, muted: true });
  const file = await record(6);
  const sound = { program: level(file, 1500), talk: level(file, TONES[0]), silence: level(file, 3000) };
  console.log(`  band levels dB: ${JSON.stringify(sound)}`);
  check('the program\'s sound is recorded, the talk voice is not', sound.program > -40 && sound.talk < sound.program - 25, sound);
  live.kill();

  // Direct SRT with a passphrase, linked to the same guest.
  await app.evaluate(`document.querySelectorAll('[data-testid=collab-panel] details').forEach((d) => (d.open = true))`);
  await type('[data-srt=name]', '직접 SRT');
  await type('[data-srt=port]', 9310);
  await type('[data-srt=pass]', PASSPHRASE);
  await click('[data-testid=collab-srt-add]');
  check('a direct SRT input is added', await until(async () => !!(await source('직접 SRT'))), await texts('[data-testid=collab-error]'));
  const direct = await source('직접 SRT');
  await until(() => app.evaluate(`[...document.querySelectorAll('[data-guest] select option')].some((o) => o.value === 'source:${direct.id}')`));
  await type('[data-guest] select', `source:${direct.id}`);
  const url = (pass) => `srt://127.0.0.1:9310?passphrase=${pass}&pbkeylen=16&pkt_size=1316`;
  const wrong = send('cyan', 1720, 'mpegts', url('not-the-passphrase-00'));
  await sleep(6000);
  check('a sender with a wrong passphrase brings nothing', !(await receiving(direct.id)).receiving);
  wrong.kill();
  await sleep(2000);
  for (const n of ['1st', '2nd', '3rd']) {
    const p = send('cyan', 1720, 'mpegts', url(PASSPHRASE));
    check(`direct SRT ${n}: picture arrives`, await until(async () => (await receiving(direct.id)).receiving && (await feed()).includes('수신 중'), 30000), await feed());
    await sleep(3000);
    p.kill();
    check(`direct SRT ${n}: and is reported gone`, await until(async () => (await feed()).includes('수신 없음'), 20000), await feed());
    await sleep(8000);
  }

  // Secrets on disk.
  await sleep(3000);
  const relayPass = /:(u[\w-]+):([\w-]+)&/.exec(srt)?.[2];
  const readPass = (await server.host('GET', `/rooms/${room.id}`)).participants[0].relay.hostRead.split(':').pop();
  await app.quit();
  const files = written();
  const holding = (secret) => files.filter(([, text]) => text.includes(secret)).map(([path]) => path.slice(data.length));
  check('the passphrase is in no settings or log file', holding(PASSPHRASE).length === 0, holding(PASSPHRASE));
  check('nor the relay passwords', relayPass && readPass && holding(relayPass).length === 0 && holding(readPass).length === 0, [holding(relayPass), holding(readPass)]);
  check('the scene collection holds a reference instead', files.some(([path, text]) => path.includes('scene-collections') && text.includes('onframe-secret:')));

  app = await launch(data, { port: 9223 });
  const again = await source('직접 SRT');
  const props = again && (await app.req('source.getProperties', { sourceId: again.id }));
  check('after a restart the input has its passphrase again', JSON.stringify(props ?? {}).includes(PASSPHRASE), again ? 'source found' : 'no source');
  const p = send('cyan', 1720, 'mpegts', url(PASSPHRASE));
  check('and receives', await until(async () => (await receiving(again.id)).receiving, 30000));
  p.kill();
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  for (const s of senders) s.kill();
  for (const p of pages) await p.close().catch(() => undefined);
  if (app) await app.quit();
  server?.stop();
  purgeKeys(data);
  await sleep(300);
  process.exit(done('COLLAB_EXTERNAL') ? 1 : 0);
}
