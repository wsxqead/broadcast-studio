// Does a crash dump of this program hold the stream key or a widget token? While a made-up key is streaming to
// a local server, a dump with the SAME options as the program's own (crash_report.cpp) is taken, plus one with
// the heap as a control (it must find the key, or the search proves nothing). Both are deleted afterwards.
// Usage: node dump-secrets.mjs <new workdir>  Env: BS_PREVIEW, BS_MEDIAMTX_EXE
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { launch, startServer, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const key = `bsfake-${randomBytes(12).toString('hex')}`;
const token = `tok${randomBytes(12).toString('hex')}`;
const NORMAL_WITH_THREADS = 0x1000; // MiniDumpNormal | MiniDumpWithThreadInfo
const WITH_HEAP = 0x1000 | 0x200; // + MiniDumpWithPrivateReadWriteMemory

const found = (file) => {
  const bytes = readFileSync(file);
  return [key, token].map((s) => bytes.includes(Buffer.from(s, 'utf8')) || bytes.includes(Buffer.from(s, 'utf16le')));
};

let app;
let server;
try {
  server = startServer(0);
  app = await launch(data);
  for (const ch of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: ch.id, muted: true });
  const profileId = (await app.req('config.list')).activeProfileId;
  const made = await app.req('config.create', { kind: 'streamPreset', addToProfileId: profileId, data: { name: 'secret', service: { adapter: 'custom-rtmp', settings: { server: 'rtmp://127.0.0.1:1935/live' } }, video: { encoderMode: 'own' } } });
  await app.req('secret.set', { presetId: made.id, value: key });
  const scenes = await app.req('scene.list');
  await app.req('source.create', { sceneId: scenes.currentSceneId ?? scenes.scenes[0].id, type: 'browser_source', name: 'widget', settings: { url: `http://127.0.0.1:9/widget?token=${token}` } });
  await app.req('output.start', { id: made.id });
  let state = '';
  for (let i = 0; i < 60 && state !== 'Streaming' && state !== 'Failed'; i++) {
    await sleep(500);
    state = (await app.req('output.list')).outputs.find((o) => o.id === made.id)?.state ?? '';
  }
  check('streaming with the made-up key', state === 'Streaming', state);
  await sleep(2000);
  const tool = fileURLToPath(new URL('minidump.py', import.meta.url));
  for (const [name, kind] of [['like-the-program', NORMAL_WITH_THREADS], ['with-heap', WITH_HEAP]]) {
    const file = `${work}/${name}.dmp`;
    const r = spawnSync('py', ['-I', tool, String(app.pid), file, String(kind)], { encoding: 'utf8' });
    if (r.status !== 0) {
      check(`dump ${name}`, false, r.stderr);
      continue;
    }
    const [k, t] = found(file);
    const size = `${Math.round(statSync(file).size / 1024)} KB`;
    if (kind === NORMAL_WITH_THREADS) {
      check('the dump the program writes does not hold the stream key', !k, size);
      check('nor the widget token', !t);
    } else check('control: a dump with the heap does show them, so the search works', k || t, `key=${k} token=${t} ${size}`);
    rmSync(file, { force: true });
  }
  await app.req('output.stop', { id: made.id });
  await sleep(1500);
} catch (e) {
  check('no error', false, e.stack);
} finally {
  await app?.quit().catch(() => undefined);
  if (app && app.exit === null) app.proc.kill();
  server?.kill();
  await sleep(500);
  if (existsSync(`${data}/settings`)) purgeKeys(data);
  console.log(`DUMP_SECRETS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
