// Can a web page in a browser source send its first load to a file of this PC (http://absolute/...)?
// The local file is a harmless one of this test; a screenshot tells whether it is drawn.
// Usage: node redirect.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
mkdirSync(work, { recursive: true });
const seen = [];
let base = '';
const local = `${work}/local.html`;
const server = createServer((req, res) => {
  seen.push(req.url);
  if (req.url === '/go') return res.writeHead(302, { Location: `http://absolute/${local}` }).end();
  res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>ok</p>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
base = `http://127.0.0.1:${server.address().port}`;
writeFileSync(local, '<body style="margin:0;background:rgb(200,0,200)"></body>'); // a colour nothing else draws

let app;
try {
  app = await launch(`${work}/data`);
  const type = (await app.req('source.types')).types.map((t) => t.id ?? t).find((t) => String(t).includes('browser'));
  const scene = (await app.req('scene.list')).scenes[0];
  const sceneId = scene.id ?? scene.sceneId;
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const shown = async () => {
    const { file } = await app.req('screenshot.take');
    await sleep(1500);
    const out = spawnSync(`${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`, ['-v', 'error', '-i', `${work}/data/recordings/${file}`, '-vf', 'crop=1:1:100:100', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']).stdout;
    return out[0] > 150 && out[1] < 60 && out[2] > 150;
  };
  const source = (name, settings) => app.req('source.create', { sceneId, type, name, settings: { width: 1920, height: 1080, ...settings } });
  await source('redirect', { url: `${base}/go` });
  await sleep(8000);
  const asked = seen.includes('/go');
  console.log(`${asked ? 'PASS' : 'FAIL'} the page asked the server`);
  const leaked = await shown();
  console.log(`${leaked ? 'FAIL' : 'PASS'} a redirect does not open a file of this PC`);
  // Control, afterwards so that nothing of it can linger: the same file opened on purpose is seen.
  await source('direct', { is_local_file: true, local_file: local });
  await sleep(6000);
  const control = await shown();
  console.log(`${control ? 'PASS' : 'FAIL'} control: the file is seen when it is opened as a local file`);
  console.log(`REDIRECT passed=${control + asked + !leaked}/3`);
  process.exitCode = control && asked && !leaked ? 0 : 1;
} catch (e) {
  console.log(`FAIL ${e.stack ?? e}`);
} finally {
  await app?.quit().catch(() => undefined);
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(`${work}/data`);
  server.close();
  process.exit(process.exitCode ?? 1);
}
