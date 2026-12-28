// Where a stream key and the tokens of widget addresses end up after a normal use: a local stream, profile export
// and diagnostic export. All values are made up for this run and everything stays on this PC.
// Usage: node secrets.mjs <new workdir>  Env: BS_PREVIEW, BS_MEDIAMTX_EXE
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { launch, sleep, purgeKeys, startServer } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const report = `${work}/out.txt`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const mark = () => randomBytes(18).toString('hex');
const key = `k${mark()}`;
const sourceToken = `s${mark()}`;
const dockToken = `d${mark()}`;

// Files under the data folder that hold any of the values, as UTF-8 or UTF-16. The browser profiles are not ours
// to keep clean (a page's address is in its history), so they are listed separately.
const holders = (value) => {
  const needles = [Buffer.from(value), Buffer.from(value, 'utf16le')];
  return readdirSync(data, { recursive: true })
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => statSync(`${data}/${f}`, { throwIfNoEntry: false })?.isFile()) // the browser removes its lock files as it closes
    .filter((f) => {
      let content;
      try {
        content = readFileSync(`${data}/${f}`);
      } catch (e) {
        if (e.code === "ENOENT") return false;
        throw e;
      }
      return needles.some((n) => content.includes(n));
    });
};
const profile = /webview|obs-browser|browser-data|dock-data/i;

let app;
let server;
try {
  server = startServer(0);
  app = await launch(data, { args: ['--dev-template', '--dialog-file', report.replaceAll('/', '\\')] });
  for (const ch of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: ch.id, muted: true });
  const config = await app.req('config.list');
  const profileId = config.activeProfileId;

  const made = await app.req('config.create', { kind: 'streamPreset', addToProfileId: profileId, data: { name: 'secret', service: { adapter: 'custom-rtmp', settings: { server: 'rtmp://127.0.0.1:1935/live' } }, video: { encoderMode: 'own' } } });
  await app.req('secret.set', { presetId: made.id, value: key });
  const scenes = await app.req('scene.list');
  const sceneId = scenes.currentSceneId ?? scenes.scenes[0].id;
  await app.req('source.create', { sceneId, type: 'browser_source', name: 'widget', settings: { url: `http://127.0.0.1:9/widget?token=${sourceToken}` } });
  await app.req('dock.create', { name: 'chat', url: `http://127.0.0.1:9/chat?token=${dockToken}` });

  await app.req('output.start', { id: made.id });
  let state = '';
  for (let i = 0; i < 60 && state !== 'Streaming' && state !== 'Failed'; i++) {
    await sleep(500);
    state = (await app.req('output.list')).outputs.find((o) => o.id === made.id)?.state ?? '';
  }
  check('the channel with the made-up key streams to the local server', state === 'Streaming', state);
  await sleep(2000);
  await app.req('output.stop', { id: made.id });
  await sleep(1500);

  const events = await app.evaluate('JSON.stringify(window.__ev ?? [])');
  check('no engine event carries the key', !events.includes(key), `${events.length} chars of events`);
  const replies = JSON.stringify([await app.req('config.list'), await app.req('output.list')]);
  check('no reply to the page carries the key', !replies.includes(key));

  await app.req('config.export', { profileId });
  const exported = readFileSync(report, 'utf8');
  check('the profile export has no key and no address token', [key, sourceToken, dockToken].every((v) => !exported.includes(v)) && exported.includes('REDACTED'), `key ${exported.includes(key)}, source token ${exported.includes(sourceToken)}, dock token ${exported.includes(dockToken)}`);
  for (const v of [sourceToken, dockToken, key]) if (exported.includes(v)) console.log(`NOTE around: ${exported.slice(Math.max(0, exported.indexOf(v) - 160), exported.indexOf(v)).replace(/\s+/g, ' ')}`);
  await app.req('diag.export', { consent: true });
  const diag = readFileSync(report, 'utf8');
  check('the diagnostic export has no key and no address token', [key, sourceToken, dockToken].every((v) => !diag.includes(v)), `${diag.length} chars`);

  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);

  const keyFiles = holders(key);
  check('no file in the data folder holds the key', keyFiles.length === 0, keyFiles.join(', '));
  // The collection and the dock list keep addresses as they were typed (docs/36); logs must not.
  const logs = [...holders(sourceToken), ...holders(dockToken)].filter((f) => f.endsWith('.log') || f.includes('logs/') || f.includes('crash'));
  check('no log holds an address token', logs.length === 0, logs.join(', '));
  const kept = [...new Set([...holders(sourceToken), ...holders(dockToken)])];
  console.log(`NOTE files holding an address token: ${kept.filter((f) => !profile.test(f)).join(', ') || 'none'} (plus ${kept.filter((f) => profile.test(f)).length} in browser profiles)`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  server?.kill();
  await sleep(500);
  if (existsSync(`${data}/settings`)) purgeKeys(data);
  console.log(`SECRETS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
