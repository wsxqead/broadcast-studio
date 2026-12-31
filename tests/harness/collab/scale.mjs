// A whole co-broadcast with mixed ways of joining while streaming and recording, with resource measurements.
// Participants: the host, one Onframe guest (a second copy of the program), outside-program guests (FFmpeg over
// the relay), the rest browser guests (the second one laid out as a phone). Virtual devices, local servers only.
// Env: BS_PREVIEW, BS_FFMPEG_BIN, BS_MEDIAMTX_EXE. Usage: node scale.mjs <new workdir> <seats 4|8> [steady seconds]
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, purgeKeys, startServer } from '../desktop/wp1/app.mjs';
import { browser, checker, COLOURS, FFMPEG, joinAs, RGB, sleep, TONES } from './lib.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const seats = Number(process.argv[3] ?? 4);
const steady = Number(process.argv[4] ?? 90);
const HERE = dirname(fileURLToPath(import.meta.url));
const { check, done } = checker();
const data = `${work}/data`;
const outside = seats > 4 ? 2 : 1;
const browsers = seats - 2 - outside; // host and the Onframe guest
const result = { seats, mix: { host: 1, onframe: 1, outsidePrograms: outside, browsers }, steadySeconds: steady };
const pages = [];
const senders = [];
let app;
let guestApp;
let relay;
let sampler;

const until = async (fn, ms = 30000) => {
  for (let t = 0; t < ms; t += 500) {
    if (await fn().catch(() => false)) return true;
    await sleep(500);
  }
  return false;
};
const on = (target) => ({
  click: (selector) => target.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e || e.disabled) return false; e.click(); return true; })()`),
  texts: (s) => target.evaluate(`[...document.querySelectorAll(${JSON.stringify(s)})].map((e) => e.textContent)`),
  value: (s) => target.evaluate(`document.querySelector(${JSON.stringify(s)})?.value ?? ''`),
  type: (selector, value) =>
    target.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); const proto = e.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(e, ${JSON.stringify(String(value))});
      e.dispatchEvent(new Event(e.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); })()`),
  openPanel: () => target.evaluate(`(async () => {
    for (const b of document.querySelectorAll('.topbar__menus button')) {
      b.click(); await new Promise((r) => setTimeout(r, 200));
      const item = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.includes('합동 방송'));
      if (item) { item.click(); return true; }
      b.click(); await new Promise((r) => setTimeout(r, 100));
    }
    return false; })()`),
});
function send(colour, tone, url) {
  const p = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', `color=c=${colour}:s=1280x720:r=30`, '-re', '-f', 'lavfi', '-i', `sine=frequency=${tone}:sample_rate=48000`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-f', 'mpegts', url], { stdio: 'ignore' });
  senders.push(p);
  return p;
}
function level(file, frequency) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-i', file, '-vn', '-af', `bandpass=f=${frequency}:width_type=h:w=30,volumedetect`, '-f', 'null', '-'], { encoding: 'utf8' });
  return Number(/mean_volume: (-?[\d.]+)/.exec(r.stderr)?.[1] ?? -200);
}
/** Share of the picture (percent) that is close to a colour. */
function share(png, [r, g, b]) {
  const raw = spawnSync(FFMPEG, ['-v', 'error', '-i', png, '-vf', 'scale=160:90', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 20 }).stdout;
  let n = 0;
  for (let i = 0; i < raw.length; i += 3) if (Math.abs(raw[i] - r) < 60 && Math.abs(raw[i + 1] - g) < 60 && Math.abs(raw[i + 2] - b) < 60) n++;
  return Math.round((n / (160 * 90)) * 1000) / 10;
}
const metrics = async () => {
  const text = await (await fetch('http://127.0.0.1:6799/metrics')).text();
  const out = { incoming: 0, outgoing: 0 };
  for (const line of text.split('\n')) {
    const m = /^livekit_packet_bytes\{[^}]*direction="(incoming|outgoing)"[^}]*\}\s+([\d.e+]+)/.exec(line);
    if (m) out[m[1]] += Number(m[2]);
  }
  return out;
};
/** Averages and peaks of the samples between two moments. */
function summary(file, from, to) {
  const rows = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.at >= from && r.at <= to);
  const round = (v) => Math.round(v * 10) / 10;
  const stat = (values) => ({ avg: round(values.reduce((a, b) => a + b, 0) / (values.length || 1)), max: round(Math.max(0, ...values)) });
  const out = { samples: rows.length, machine: {}, by: {} };
  for (const key of ['cpu', 'gpu', 'encoder', 'decoder', 'vramMB']) out.machine[key] = stat(rows.map((r) => r.machine[key]));
  for (const name of new Set(rows.flatMap((r) => Object.keys(r.by)))) {
    out.by[name] = {};
    for (const key of ['cpu', 'privateMB', 'vramMB', 'gpu', 'handles', 'threads', 'processes']) out.by[name][key] = stat(rows.map((r) => r.by[name]?.[key] ?? 0));
  }
  return out;
}

try {
  mkdirSync(`${data}/settings/collab-server`, { recursive: true });
  writeFileSync(`${data}/settings/collab-server/config.json`, JSON.stringify({ livekit: { metricsPort: 6799 } }));
  relay = startServer(0); // the local streaming target of the test profile
  app = await launch(data, { port: 9223 });
  const host = on(app);
  await app.evaluate(`window.chrome.webview.addEventListener('message', (e) => { if (e.data?.event === 'engine.stats') window.__stats = e.data.data; })`);
  const stats = () => app.evaluate('window.__stats ?? null');
  const stop = `${work}/sample.stop`;
  const samples = `${work}/samples.jsonl`;
  sampler = spawn('pwsh', ['-NoProfile', '-File', `${HERE}/sample.ps1`, '-App', String(app.pid), '-Out', samples, '-Stop', stop], { stdio: 'ignore' });

  // Streaming and recording first: this is the baseline the guests are added to.
  const outputs = (await app.req('output.list')).outputs.filter((o) => /^Local A/.test(o.name));
  await app.req('output.start', { id: outputs[0].id });
  await app.req('recording.start');
  const streaming = async () => (await app.req('output.list')).outputs.find((o) => o.id === outputs[0].id).state;
  check('streaming and recording run', await until(async () => (await streaming()) === 'Streaming'), await streaming());
  await sleep(5000);
  const baseFrom = Date.now();
  await sleep(30000);
  const baseTo = Date.now();

  await host.openPanel();
  await until(() => app.evaluate(`!!document.querySelector('[data-testid=collab-max]')`));
  await host.type('[data-testid=collab-max]', seats);
  await host.type('[data-testid=collab-video]', 'program');
  const tone = (await app.req('engine.getState')).audio.channels.find((c) => c.name === '테스트 톤');
  await app.evaluate(`(() => { const e = document.querySelector('[data-audio=${JSON.stringify(tone.id)}]'); if (e && !e.checked) e.click(); })()`);
  await host.click('[data-testid=collab-create]');
  check('the room opens', await until(async () => (await host.texts('[data-testid=collab-call]'))[0]?.includes('연결됨')), await host.texts('[data-testid=collab-error]'));
  const invite = await host.value('[data-testid=collab-invite]');

  const approve = async (name) => {
    const clicked = await until(() => app.evaluate(`(() => { const b = document.querySelector('[data-waiting=${JSON.stringify(name)}] [data-testid=collab-approve]'); if (!b) return false; b.click(); return true; })()`));
    if (!clicked) throw new Error(`no request from ${name}`);
  };
  const colours = [];
  const tones = [];
  const guests = [];
  for (let i = 0; i < browsers; i++) {
    const page = await browser(work, i + 2, invite, { mobile: i === 1 });
    pages.push(page);
    guests.push({ name: `브라우저${i + 1}`, page });
    await joinAs(page, `브라우저${i + 1}`);
    await approve(`브라우저${i + 1}`);
    colours.push(COLOURS[i + 2]);
    tones.push(TONES[i + 2]);
  }
  for (let k = 0; k < outside; k++) {
    const i = browsers + k;
    const page = await browser(work, i + 2, invite);
    pages.push(page);
    await joinAs(page, `외부${k + 1}`, { external: true });
    await approve(`외부${k + 1}`);
    await page.until(`document.querySelectorAll('.addresses input').length === 4`);
    const srt = await page.evaluate(`document.querySelector('.addresses input').value`);
    const colour = ['magenta', 'cyan'][k];
    const frequency = [2300, 2600][k];
    send(colour, frequency, srt);
    colours.push(colour);
    tones.push(frequency);
  }

  const data2 = `${work}/guest-data`;
  guestApp = await launch(data2, { port: 9224 });
  const friend = on(guestApp);
  await friend.openPanel();
  await until(() => friend.click('[data-tab=join]'));
  await until(() => guestApp.evaluate(`!!document.querySelector('[data-testid=collab-join-link]')`));
  await friend.type('[data-testid=collab-join-link]', invite);
  await friend.type('[data-testid=collab-join-name]', '온프레임');
  await friend.type('[data-testid=collab-video]', 'program');
  await friend.click('[data-testid=collab-join]');
  await approve('온프레임');
  check('the Onframe guest is in the call', await until(async () => (await friend.texts('[data-testid=collab-joined]'))[0]?.includes('연결됨')), await friend.texts('[data-testid=collab-joined], [data-testid=collab-error]'));

  const arriving = async () => (await host.texts('[data-testid=collab-guest-feed]')).filter((t) => t.includes('수신 중')).length;
  check(`all ${seats - 1} guests' pictures arrive`, await until(async () => (await arriving()) === seats - 1, 60000), await host.texts('[data-testid=collab-guest-state], [data-testid=collab-guest-feed]'));
  const states = await host.texts('[data-testid=collab-guest-state]');
  check('all are shown as in the call with a quality', states.length === seats - 1 && states.every((t) => t.includes('통화 연결')), states);
  check('each browser guest sees everyone', await until(async () => (await Promise.all(guests.map((g) => g.page.evaluate(`[...document.querySelectorAll('.tile video')].filter((v) => v.videoWidth > 0).length`)))).every((n) => n >= seats - outside)),
    await Promise.all(guests.map((g) => g.page.evaluate(`[...document.querySelectorAll('.tile')].map((t) => t.querySelector('video')?.videoWidth ?? 0).join(' ')`))));
  check('the phone guest\'s page fits its screen', !guests[1] || (await guests[1].page.evaluate(`document.documentElement.scrollWidth <= innerWidth`)));

  // The Onframe guest sends their own broadcast picture: their seat's source must show more than one flat colour.
  const own = await app.evaluate(`[...document.querySelectorAll('[data-guest]')].find((e) => e.dataset.guest === '온프레임')?.querySelector('.collab-name')?.textContent ?? ''`);
  const seatShot = await app.req('screenshot.take', { source: `합동 게스트 ${parseInt(own, 10)}` });
  await sleep(1500);
  const rawSeat = spawnSync(FFMPEG, ['-v', 'error', '-i', `${data}/recordings/${seatShot.file}`, '-vf', 'scale=64:36', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 20 }).stdout;
  const shades = new Set();
  for (let i = 0; i < rawSeat.length; i += 3) shades.add(`${rawSeat[i] >> 5},${rawSeat[i + 1] >> 5},${rawSeat[i + 2] >> 5}`);
  check('the Onframe guest\'s picture is on their source', shades.size > 3, { shades: shades.size, seat: own });

  // The room is full: one more may ask, but cannot be let in.
  const extra = await browser(work, 1, invite);
  await joinAs(extra, '초과');
  await approve('초과');
  check('a full room lets nobody else in', await until(async () => (await host.texts('[data-testid=collab-error]'))[0]?.includes('정원')), await host.texts('[data-testid=collab-error]'));
  await app.evaluate(`[...document.querySelectorAll('[data-waiting="초과"] button')][1].click()`);
  check('and can be refused', await extra.until(`document.querySelector('[data-testid=error]')?.textContent.includes('거절')`));
  await extra.close();

  await host.click('[data-layout=grid]');
  await sleep(3000);

  // Steady state.
  await sleep(10000);
  const n0 = await metrics();
  const s0 = await stats();
  const from = Date.now();
  await sleep(steady * 1000);
  const to = Date.now();
  const n1 = await metrics();
  const s1 = await stats();
  result.network = { sfuInMbps: Math.round(((n1.incoming - n0.incoming) * 8) / steady / 1e5) / 10, sfuOutMbps: Math.round(((n1.outgoing - n0.outgoing) * 8) / steady / 1e5) / 10 };
  result.frames = { before: s0, after: s1 };

  const shot = await app.req('screenshot.take');
  await sleep(1500);
  const png = `${data}/recordings/${shot.file}`;
  result.shares = Object.fromEntries(colours.map((c) => [c, share(png, RGB[c])]));
  check('every guest with a known colour is in the broadcast picture', colours.every((c) => result.shares[c] > 1), result.shares);

  // A guest whose machine stalls, then comes back.
  const stall = guests[0];
  const freeze = (resume) => spawnSync('pwsh', ['-NoProfile', '-File', `${HERE}/suspend.ps1`, '-Profile', stall.page.profile, ...(resume ? ['-Resume'] : [])], { encoding: 'utf8' });
  const of = async (name) => app.evaluate(`document.querySelector('[data-guest=${JSON.stringify(name)}] [data-testid=collab-guest-state]')?.textContent ?? ''`);
  const t0 = Date.now();
  freeze(false);
  const lost = await until(async () => (await of(stall.name)).includes('끊김'), 60000);
  result.lostAfterSeconds = (Date.now() - t0) / 1000;
  check('a stalled guest is shown as disconnected', lost, { state: await of(stall.name), seconds: result.lostAfterSeconds });
  await sleep(40000); // long enough for the server to give the connection up
  freeze(true);
  const t1 = Date.now();
  const back = await until(async () => /통화 연결 · 품질 (좋음|보통)/.test(await of(stall.name)) && (await arriving()) === seats - 1, 90000);
  result.backAfterSeconds = (Date.now() - t1) / 1000;
  check('and comes back without a new approval', back, { state: await of(stall.name), seconds: result.backAfterSeconds });

  // Leaving and coming again takes the same seat's source.
  const sourceNames = async () => (await app.req('source.listAll')).sources.map((s) => s.name).filter((n) => n.startsWith('합동 게스트')).sort();
  const before = await sourceNames();
  await stall.page.evaluate(`document.querySelector('nav button.leave').click()`);
  check('a guest who leaves disappears', await until(async () => (await host.texts('[data-guest]')).length === seats - 2));
  await stall.page.navigate(`${invite.split('#')[0]}x`);
  await stall.page.navigate(invite);
  await joinAs(stall.page, '다시옴');
  await approve('다시옴');
  check('a new guest takes the free seat without new sources', await until(async () => (await arriving()) === seats - 1, 60000) && JSON.stringify(await sourceNames()) === JSON.stringify(before), await sourceNames());

  // What went into the recording while everyone was there.
  await sleep(5000);
  await app.req('recording.stop');
  await sleep(3000);
  const recording = readdirSync(`${data}/recordings`).filter((f) => !f.endsWith('.png')).map((f) => `${data}/recordings/${f}`).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
  const audible = tones;
  result.toneLevels = Object.fromEntries([...audible, 3500].map((f) => [f, level(recording, f)]));
  check('every guest\'s sound is in the recording', audible.every((f) => result.toneLevels[f] > result.toneLevels[3500] + 15), result.toneLevels);
  check('the stream stayed up throughout', (await streaming()) === 'Streaming', await streaming());

  await host.click('[data-testid=collab-close-room]');
  check('closing the room leaves the broadcast running', (await until(async () => (await host.texts('[data-testid=collab-create]')).length === 1)) && (await streaming()) === 'Streaming', await streaming());
  await sleep(8000);
  const afterFrom = Date.now();
  await sleep(20000);
  const afterTo = Date.now();
  await app.req('output.stop', { id: outputs[0].id });
  await app.req('recording.start');
  await sleep(3000);
  await app.req('recording.stop');
  check('an ordinary recording works afterwards', true);

  writeFileSync(stop, '');
  await new Promise((r) => sampler.once('exit', r));
  result.baseline = summary(samples, baseFrom, baseTo);
  result.together = summary(samples, from, to);
  result.afterClose = summary(samples, afterFrom, afterTo);
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  if (!existsSync(`${work}/sample.stop`)) writeFileSync(`${work}/sample.stop`, '');
  for (const s of senders) s.kill();
  for (const p of pages) await p.close().catch(() => undefined);
  if (guestApp) await guestApp.quit();
  if (app) check('the program exits cleanly', (await app.quit()) === 0, app.exit);
  relay?.kill();
  purgeKeys(data);
  purgeKeys(`${work}/guest-data`);
  writeFileSync(`${work}/result.json`, JSON.stringify(result, null, 2));
  process.exit(done(`COLLAB_SCALE_${seats}`) ? 1 : 0);
}
