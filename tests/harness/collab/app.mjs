// Onframe as the host, against the real server with virtual browser guests.
// Env: BS_PREVIEW, BS_FFMPEG_BIN. Usage: node app.mjs <new workdir>
import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { launch, purgeKeys } from '../desktop/wp1/app.mjs';
import { browser, checker, collabServer, FFMPEG, joinAs, sleep, TONES } from './lib.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const { check, done } = checker();
const data = `${work}/data`;
const pages = [];
let server;
let app;

const until = async (fn, ms = 20000) => {
  for (let t = 0; t < ms; t += 400) {
    if (await fn().catch(() => false)) return true;
    await sleep(400);
  }
  return false;
};
const exists = (s) => app.evaluate(`!!document.querySelector(${JSON.stringify(s)})`);
const textOf = (s) => app.evaluate(`[...document.querySelectorAll(${JSON.stringify(s)})].map((e) => e.textContent)`);
const type = (selector, value) =>
  app.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); const proto = e.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(e, ${JSON.stringify(value)});
    e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`);
/** Loudness of one frequency in a media file's sound, dB. */
function level(file, frequency) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-i', file, '-vn', '-af', `bandpass=f=${frequency}:width_type=h:w=30,volumedetect`, '-f', 'null', '-'], { encoding: 'utf8' });
  return Number(/mean_volume: (-?[\d.]+)/.exec(r.stderr)?.[1] ?? -200);
}
/** How loud each frequency is in the sound a guest page receives from the host, dB of the spectrum peak. */
const heard = (page, identity, frequencies) =>
  page.evaluate(`(async () => {
    const tile = document.querySelector('.tile[data-identity=${JSON.stringify(identity)}]');
    const el = [...(tile?.querySelectorAll('video') ?? [])].find((v) => !v.muted && v.srcObject?.getAudioTracks().length);
    if (!el) return null;
    const ctx = new AudioContext(); await ctx.resume();
    const an = ctx.createAnalyser(); an.fftSize = 8192; an.smoothingTimeConstant = 0.2;
    ctx.createMediaStreamSource(el.srcObject).connect(an);
    await new Promise((r) => setTimeout(r, 1500));
    const bins = new Float32Array(an.frequencyBinCount); an.getFloatFrequencyData(bins);
    const step = ctx.sampleRate / an.fftSize;
    const out = ${JSON.stringify(frequencies)}.map((f) => Math.round(Math.max(...bins.slice(Math.floor((f - 20) / step), Math.ceil((f + 20) / step)))));
    await ctx.close(); return out; })()`);

try {
  server = await collabServer(work);
  app = await launch(data, { port: 9223 });
  await app.req('collab.set', { mode: 'remote', serverUrl: server.cfg.publicUrl, hostKey: server.cfg.secrets.hostKey });
  const got = await app.req('collab.get');
  check('the host key is saved and never read back', got.hasKey === true && !JSON.stringify(got).includes(server.cfg.secrets.hostKey), got);
  const refused = await app.raw('collab.set', { serverUrl: 'http://192.0.2.1:7890' });
  check('plain http to another computer is refused', !refused.ok, refused.error);

  // Open the panel from the menu.
  const opened = await app.evaluate(`(async () => {
    for (const b of document.querySelectorAll('.topbar__menus button')) {
      b.click(); await new Promise((r) => setTimeout(r, 200));
      const item = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.includes('합동 방송'));
      if (item) { item.click(); return true; }
      b.click(); await new Promise((r) => setTimeout(r, 100));
    }
    return false; })()`);
  check('the panel opens from the menu', opened && (await until(() => exists('[data-testid=collab-panel]'))));

  // The sound into the call: the test tone stands in for a microphone.
  const state = await app.req('engine.getState');
  const channels = state.audio.channels;
  const tone = channels.find((c) => c.sourceType === 'ffmpeg_source') ?? channels.find((c) => c.role === '');
  check('the test template has a sounding channel', !!tone, channels.map((c) => `${c.name}:${c.sourceType}`));
  await until(() => app.evaluate(`!!document.querySelector('[data-audio=${JSON.stringify(tone.id)}]')`));
  await app.evaluate(`(() => { const e = document.querySelector('[data-audio=${JSON.stringify(tone.id)}]'); if (!e.checked) e.click(); })()`);
  await type('[data-testid=collab-video]', 'program');
  await type('[data-testid=collab-room-name]', '앱 시험');
  await app.evaluate(`document.querySelector('[data-testid=collab-create]').click()`);
  check('a room is created and the host is in the call', await until(async () => (await textOf('[data-testid=collab-call]'))[0]?.includes('연결됨')), await textOf('[data-testid=collab-call], [data-testid=collab-error]'));
  const room = (await server.host('GET', '/rooms')).rooms[0];
  const view = () => server.host('GET', `/rooms/${room.id}`);
  check('the host publishes picture and sound', await until(async () => (await view()).hostConnected === true), await view());

  const guest = await browser(work, 0, room.inviteUrl);
  const second = await browser(work, 1, room.inviteUrl);
  pages.push(guest, second);
  await joinAs(guest, '빨강');
  await joinAs(second, '초록');
  check('both show up as waiting', await until(async () => (await textOf('[data-waiting]')).length === 2));
  await app.evaluate(`document.querySelector('[data-waiting="빨강"] [data-testid=collab-approve]').click()`);
  await sleep(1500);
  await app.evaluate(`document.querySelector('[data-waiting="초록"] [data-testid=collab-approve]').click()`);
  const names = async () => (await app.req('source.listAll')).sources.map((s) => s.name);
  check('each guest gets a source of their own', await until(async () => (await names()).includes('합동 게스트 1') && (await names()).includes('합동 게스트 2')), await names());
  check('their pictures arrive in the engine', await until(async () => (await textOf('[data-testid=collab-guest-feed]')).filter((t) => t.includes('수신 중')).length === 2, 30000), await textOf('[data-testid=collab-guest-feed], [data-testid=collab-error]'));

  const hostTile = `[...document.querySelectorAll('.tile')].find((t) => t.dataset.identity === 'host')`;
  check('the guest sees the host\'s broadcast picture', await guest.until(`(${hostTile})?.querySelector('video')?.videoWidth > 0`, 20000));
  const sound = await heard(guest, 'host', [440, 1000, TONES[0], TONES[1]]);
  check('the guest hears the host\'s chosen sound', sound && Math.max(sound[0], sound[1]) > -60, sound);
  check('and neither their own voice nor the other guest comes back from the host', sound && sound[2] < -70 && sound[3] < -70, sound);

  await app.evaluate(`document.querySelector('[data-layout=grid]').click()`);
  await sleep(1500);
  const shot = await app.req('screenshot.take');
  await sleep(1000);
  const png = shot.file ? `${data}/recordings/${shot.file}` : null;
  if (png) {
    const r = spawnSync(FFMPEG, ['-v', 'error', '-i', png, '-vf', 'scale=64:36', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 20 });
    let red = 0;
    let green = 0;
    for (let i = 0; i < r.stdout.length; i += 3) {
      const [R, G, B] = r.stdout.subarray(i, i + 3);
      if (R > 200 && G < 60 && B < 60) red++;
      if (G > 200 && R < 60 && B < 60) green++;
    }
    check('both guests are in the broadcast picture after the grid layout', red > 100 && green > 100, { red, green, png });
  } else check('a screenshot of the broadcast picture', false, shot);

  await app.req('recording.start');
  await sleep(6000);
  await app.req('recording.stop');
  await sleep(2500);
  const rec = `${data}/recordings`;
  const file = readdirSync(rec).map((f) => `${rec}/${f}`).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  const levels = [TONES[0], TONES[1], 3000].map((f) => level(file, f));
  check('both guests\' sound is in the recording', levels[0] > levels[2] + 20 && levels[1] > levels[2] + 20, levels);

  await app.evaluate(`document.querySelector('[data-guest="빨강"] button').click()`);
  check('a removed guest leaves the list and is told', (await until(async () => (await textOf('[data-guest]')).length === 1)) && (await guest.until(`document.querySelector('[data-testid=error]')?.textContent.includes('내보내졌')`)));
  await app.evaluate(`document.querySelector('[data-testid=collab-close-room]').click()`);
  check('closing the room ends the call for the guest', await second.until(`document.querySelector('[data-testid=error]')?.textContent.includes('종료')`, 15000));
  check('and the panel returns to the start', await until(() => exists('[data-testid=collab-create]')));
  const after = await app.req('engine.getState');
  check('the engine carries on after the room is closed', after.ready === true);
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  for (const p of pages) await p.close().catch(() => undefined);
  if (app) check('the program exits cleanly', (await app.quit()) === 0, app.exit);
  server?.stop();
  purgeKeys(data);
  await sleep(300);
  process.exit(done('COLLAB_APP') ? 1 : 0);
}
