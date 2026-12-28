// Two things another person can try on this program: a profile file that points at other computers, and a
// remote controller that moves the stored stream key to its own server. Everything stays on this PC.
// Usage: node imports.mjs <new workdir>  Env: BS_PREVIEW
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const report = `${work}/bundle.json`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const PORT = 4477;
const sha = (s) => createHash('sha256').update(s).digest('base64');
/** A controller: resolves once identified (or closed). */
function controller(password, { identify = true } = {}) {
  return new Promise((done) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, 'obswebsocket.json');
    const c = { ws, events: [], waiting: new Map(), next: 1, closed: null, identified: false };
    c.req = (requestType, requestData) =>
      new Promise((res) => {
        const requestId = String(c.next++);
        c.waiting.set(requestId, res);
        ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
        setTimeout(() => res({ requestStatus: { result: false, code: -1 } }), 5000);
      });
    c.batch = (requests, haltOnFailure = false) =>
      new Promise((res) => {
        const requestId = `b${c.next++}`;
        c.waiting.set(requestId, res);
        ws.send(JSON.stringify({ op: 8, d: { requestId, haltOnFailure, requests } }));
        setTimeout(() => res({ results: null }), 5000);
      });
    ws.onmessage = (m) => {
      const { op, d } = JSON.parse(m.data);
      if (op === 0) {
        if (!identify) return done(c);
        const auth = sha(sha(password + d.authentication.salt) + d.authentication.challenge);
        ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, authentication: auth } }));
      } else if (op === 2) {
        c.identified = true;
        done(c);
      } else if (op === 5) c.events.push(d);
      else if (op === 7 || op === 9) c.waiting.get(d.requestId)?.(d);
    };
    ws.onclose = (e) => {
      c.closed = e.code;
      done(c);
    };
    ws.onerror = () => done(c); // a connection refused outright reports no close
  });
}

let app;
try {
  app = await launch(data, { args: ['--dev-template', '--dialog-file', report.replaceAll('/', '\\')] });
  for (const ch of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: ch.id, muted: true });
  let config = await app.req('config.list');
  const profileId = config.activeProfileId;

  // ---- a planted profile file
  await app.req('config.export', { profileId });
  const bundle = JSON.parse(readFileSync(report, 'utf8'));
  const source = (name, type, settings) => ({ id: `src-${name}`, name, type, settings });
  bundle.items.sceneCollection[0].name = 'planted-collection';
  bundle.items.sceneCollection[0].sources.push(
    source('unc', 'image_source', { file: '\\\\127.0.0.1\\bs-none\\a.png' }),
    source('page', 'browser_source', { is_local_file: true, local_file: '//127.0.0.1/bs-none/p.html' }),
    source('abs', 'browser_source', { url: 'http://absolute/C:/bs-none.txt' }),
    source('media', 'ffmpeg_source', { local_file: 'file://bs-none.invalid/share/v.mp4', playlist: [{ value: '/\\127.0.0.1\\bs-none\\b.mp4' }] }),
    source('dots', 'browser_source', { is_local_file: true, local_file: 'C:/x/..///127.0.0.1/bs-none/p.html' }),
    ...['http:/absolute/C:/a', 'http:\\\\absolute\\a', 'http://x@absolute/a', 'http://%61bsolute/a', 'http://abso\tlute/a', 'http://ABSOLUTE./a'].map((url, i) => source(`abs${i}`, 'browser_source', { url })),
    ...['http:///absolute/a', 'http:////absolute/a', 'http://\uff41bsolute/a', 'http://abso\u00adlute/a', 'absolute./a'].map((url, i) => source(`host${i}`, 'browser_source', { url })),
    source('list', 'ffmpeg_source', { is_local_file: false, input: 'http://192.0.2.1/list', input_format: 'concat', ffmpeg_options: 'safe=0 protocol_whitelist=file,http,tcp' }),
    source('plain', 'browser_source', { url: 'example.com/widget?x=1' }),
    source('concat', 'ffmpeg_source', { local_file: 'concat:\\\\127.0.0.1\\bs-none\\a.mp4', input: 'subfile,,start,0,end,0,,:\\\\h\\a' }),
    source('nt', 'image_source', { file: '\\??\\UNC\\127.0.0.1\\bs-none\\a.png' }),
    source('screen', 'monitor_capture', { monitor_id: '\\\\?\\DISPLAY#BS#1', url: 'https://example.invalid/w?x=1', input: 'rtsp://u:p@192.0.2.1/cam' }),
    source('kept', 'image_source', { file: 'C:/bs-none/kept.png', text: '// shown text', url: 'file:///C:/bs-none/page.html' }),
  );
  writeFileSync(report, JSON.stringify(bundle));
  await app.req('config.import');
  await sleep(500);
  const saved = readdirSync(`${data}/settings/scene-collections`).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(`${data}/settings/scene-collections/${f}`, 'utf8'))).find((c) => c.name.startsWith('planted-collection'));
  const of = (name) => saved?.sources.find((s) => s.name === name)?.settings ?? {};
  check('a UNC file is emptied', of('unc').file === '', JSON.stringify(of('unc')));
  check('a page on another computer is emptied', of('page').local_file === '', JSON.stringify(of('page')));
  check('the local-file address of the browser source is emptied', of('abs').url === '', JSON.stringify(of('abs')));
  check('file://host and a list entry are emptied', of('media').local_file === '' && of('media').playlist?.[0]?.value === '', JSON.stringify(of('media')));
  check('files of this PC and shown text stay', of('kept').file === 'C:/bs-none/kept.png' && of('kept').text === '// shown text' && of('kept').url === 'file:///C:/bs-none/page.html', JSON.stringify(of('kept')));

  check('spellings that reach another computer are emptied', of('dots').local_file === '' && [0, 1, 2, 3, 4, 5].every((i) => of(`abs${i}`).url === '') && of('concat').local_file === '' && of('concat').input === '' && of('nt').file === '', JSON.stringify([of('dots'), of('abs0'), of('abs1'), of('abs2'), of('abs3'), of('abs4'), of('abs5'), of('concat'), of('nt')]));
  check('hosts the browser would read as its local-file host are emptied', [0, 1, 2, 3, 4].every((i) => of(`host${i}`).url === ''), JSON.stringify([0, 1, 2, 3, 4].map((i) => of(`host${i}`).url)));
  check('FFmpeg options are not taken from a file', of('list').ffmpeg_options === '' && of('list').input === 'http://192.0.2.1/list', JSON.stringify(of('list')));
  check('an address without a scheme stays', of('plain').url === 'example.com/widget?x=1', JSON.stringify(of('plain')));
  check('the chosen monitor and ordinary addresses stay', of('screen').monitor_id === '\\\\?\\DISPLAY#BS#1' && of('screen').url === 'https://example.invalid/w?x=1' && of('screen').input === 'rtsp://u:p@192.0.2.1/cam', JSON.stringify(of('screen')));

  // ---- the remote controller and the stored key
  config = await app.req('config.list');
  const presetId = config.items.profile.find((p) => p.id === profileId).outputs[0].streamPresetId;
  const server = async () => (await app.req('config.list')).items.streamPreset.find((p) => p.id === presetId).service.settings.server;
  await app.req('secret.set', { presetId, value: 'bs-imports-key' });
  const before = await server();
  const { password } = await app.req('websocket.setPassword', {});
  await app.req('websocket.set', { enabled: true, external: false, port: PORT, allowService: true });
  const c = await controller(password);
  const set = (settings) => c.req('SetStreamServiceSettings', { streamServiceType: 'rtmp_custom', streamServiceSettings: settings });
  const moved = await set({ server: 'rtmp://bs-other.invalid/live' });
  check('another server without its key is refused', c.identified && !moved.requestStatus.result && (await server()) === before, `${moved.requestStatus.code} ${moved.requestStatus.comment}`);
  const same = await set({ server: `${before}2` });
  check('another path of the same server is allowed', same.requestStatus.result && (await server()) === `${before}2`, `${same.requestStatus.code} ${same.requestStatus.comment}`);
  const long = await set({ server: 'rtmp://bs-other.invalid/live', key: 'k'.repeat(513) });
  check('another server with a key that cannot be stored changes nothing', !long.requestStatus.result && (await server()) === `${before}2`, `${long.requestStatus.code}`);
  await app.req('secret.set', { presetId, value: 'bs-password', kind: 'password' }).catch(async () => app.req('secret.set', { presetId, value: 'bs-password' }));
  const withKey = await set({ server: 'rtmp://bs-other.invalid/live', key: 'bs-new-key' });
  check('a channel with a password is not moved by a controller', !withKey.requestStatus.result && (await server()) === `${before}2`, `${withKey.requestStatus.code} ${withKey.requestStatus.comment}`);
  await app.req('websocket.set', { enabled: false, external: false, port: PORT, allowService: false });
  c.ws.close();

  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`IMPORTS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
