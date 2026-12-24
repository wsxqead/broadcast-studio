// Program screenshot, diagnostic export with consent, per-channel network options against a local server,
// and the platform list of "add channel". Everything stays on this PC.
// Usage: node features.mjs <new workdir>  Env: BS_PREVIEW, BS_MEDIAMTX_EXE
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { launch, sleep, purgeKeys, startServer } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const report = `${work}/report.txt`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const pngSize = (file) => {
  const d = readFileSync(file);
  return d.subarray(1, 4).toString() === 'PNG' ? [d.readUInt32BE(16), d.readUInt32BE(20)] : null;
};

let app;
let server;
try {
  server = startServer(0);
  app = await launch(data, { args: ['--dev-template', '--dialog-file', report.replaceAll('/', '\\')] });
  for (const ch of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: ch.id, muted: true });
  await sleep(1000);

  // ---- screenshot
  const shot = await app.req('screenshot.take');
  const folder = `${data}/recordings`;
  const video = (await app.req('engine.getState')).video;
  const size = existsSync(`${folder}/${shot.file}`) ? pngSize(`${folder}/${shot.file}`) : null;
  check('saves the Program picture as a PNG of the canvas size', size?.[0] === video.baseWidth && size?.[1] === video.baseHeight, `${shot.file} ${size}`);
  const second = await app.req('screenshot.take');
  check('a second one does not replace the first', second.file !== shot.file && readdirSync(folder).filter((f) => f.endsWith('.png')).length === 2, second.file);
  const none = await app.raw('screenshot.take', { source: 'no such source' });
  check('an unknown source is refused', !none.ok && /no_picture/.test(none.error.message));

  // ---- diagnostic export
  const refused = await app.raw('diag.export', { consent: false });
  check('nothing is written without consent', !refused.ok && /consent_required/.test(refused.error.message) && !existsSync(report));
  await app.req('diag.export', { consent: true });
  const text = existsSync(report) ? readFileSync(report, 'utf8') : '';
  check('writes versions, system facts and the log', /libobs \d/.test(text) && /Windows 10\.0\./.test(text) && text.includes('[HOST]'), `${text.length} chars`);
  const leaks = [userInfo().username, hostname()].filter((s) => s.length >= 3 && text.toLowerCase().includes(s.toLowerCase()));
  check('no user or computer name, no stream address', leaks.length === 0 && !/rtmps?:\/\/(?!REDACTED)/.test(text), leaks.join());

  // ---- an imported browser source cannot raise its control of the program, however the number is written
  const profileId = (await app.req('config.list')).activeProfileId;
  await app.req('config.export', { profileId });
  const bundle = JSON.parse(readFileSync(report, 'utf8'));
  const source = (name, level) => ({ name, id: 'browser_source', settings: { url: 'about:blank', webpage_control_level: level } });
  bundle.items.sceneCollection[0].planted = [source('a', 10), source('b', 5), source('c', 3.0)];
  writeFileSync(report, JSON.stringify(bundle).replace('"webpage_control_level":5', '"webpage\\u005fcontrol_level":5'));
  const imported = await app.req('config.import');
  await sleep(500);
  const documents = readdirSync(data, { recursive: true }).filter((f) => f.endsWith('.json')).map((f) => readFileSync(`${data}/${f}`, 'utf8')).filter((s) => s.includes('"planted"'));
  const levels = documents.flatMap((s) => [...s.matchAll(/"webpage(?:_|\\u005f)control_level"\s*:\s*([0-9.e+]+)/g)].map((m) => Number(m[1])));
  check('imported pages are limited to read access', levels.length >= 3 && levels.every((v) => v <= 1), `${levels} ${JSON.stringify(imported).slice(0, 80)}`);
  rmSync(report, { force: true });

  // ---- per-channel network options
  const cfg = await app.req('config.list');
  const active = cfg.activeProfileId;
  const made = await app.req('config.create', { kind: 'streamPreset', addToProfileId: active, data: { name: 'net', service: { adapter: 'custom-rtmp', settings: { server: 'rtmp://127.0.0.1:1935/live' } }, video: { encoderMode: 'own' }, network: { dynamicBitrate: true, lowLatency: true } } });
  const saved = (await app.req('config.list')).items.streamPreset.find((p) => p.id === made.id);
  check('the options are kept', saved.network?.dynamicBitrate === true && saved.network?.lowLatency === true, JSON.stringify(saved.network));
  await app.req('secret.set', { presetId: made.id, value: 'bs-features-key' });
  await app.req('output.start', { id: made.id });
  let state = '';
  for (let i = 0; i < 60 && state !== 'Streaming' && state !== 'Failed'; i++) {
    await sleep(500);
    state = (await app.req('output.list')).outputs.find((o) => o.id === made.id)?.state ?? '';
  }
  await sleep(3000);
  const out = (await app.req('output.list')).outputs.find((o) => o.id === made.id);
  check('a channel with both options streams to the local server', state === 'Streaming' && out.bytesTotal > 0, `${state} ${out?.bytesTotal}`);
  await app.req('output.stop', { id: made.id });
  await sleep(1500);

  // ---- "add channel" shows the list even where an older version stored a platform
  await app.evaluate(`localStorage.setItem('ui.channelDefaults', JSON.stringify({platformId:'twitch',encoder:'nvenc',bitrateKbps:4500})); setTimeout(() => location.reload(), 50)`);
  await sleep(4000);
  await app.click('[data-testid=channel-add]');
  await sleep(700);
  check('add channel lists the platforms although an old stored value names one', await app.evaluate(`!!document.querySelector('[data-testid=channel-add-pick]')`));
  const logos = await app.evaluate(`(async () => { const imgs=[...document.querySelectorAll('[data-testid=channel-add-pick] .platform-mark img')]; await Promise.all(imgs.map((i) => i.decode().catch(() => 0))); return imgs.filter((i) => i.naturalWidth > 0).length; })()`);
  check('the five platform logos load', logos === 5, `${logos}`);

  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  server?.kill();
  await sleep(500);
  purgeKeys(data);
  if (!fail) rmSync(`${data}/recordings`, { recursive: true, force: true }); // pictures this run made
  console.log(`FEATURES passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
