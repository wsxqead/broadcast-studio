// Cycle 4: what the existing media source already does with another broadcaster's feed. FFmpeg plays the remote
// PC and calls an SRT listener of our app on 127.0.0.1 (nothing leaves this PC, the passphrase is fake).
// Usage: node remote-input.mjs <new workdir>  Env: BS_PREVIEW, BS_FFMPEG_BIN
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(data, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const ffmpeg = `${process.env.BS_FFMPEG_BIN}/ffmpeg.exe`;
const SECRET = 'fake-passphrase-123';
const port = 9710;
const senders = [];
const send = (passphrase = SECRET) => {
  const p = spawn(ffmpeg, ['-v', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=s=1280x720:r=30', '-re', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-f', 'mpegts',
    `srt://127.0.0.1:${port}?mode=caller&passphrase=${passphrase}&pkt_size=1316`], { stdio: 'ignore' });
  senders.push(p);
  return p;
};

/** Every file under dir that contains the text. */
const containing = (dir, text) => readdirSync(dir, { recursive: true }).map((f) => `${dir}/${f}`)
  .filter((f) => statSync(f).isFile() && statSync(f).size < 4e6 && !/EBWebView|browser-docks|webview-data/.test(f.replaceAll('\\', '/')))
  .filter((f) => readFileSync(f).includes(text)).map((f) => f.slice(dir.length + 1).replaceAll('\\', '/'));

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const type = (await app.req('source.types')).types.find((t) => t.category === 'media').id;
  const scene = (await app.req('scene.create', { name: '합동' })).sceneId;
  await app.req('scene.select', { sceneId: scene });
  const guest = await app.req('source.create', { sceneId: scene, type, name: '게스트', settings: { is_local_file: false,
    input: `srt://127.0.0.1:${port}?mode=listener&passphrase=${SECRET}`, input_format: 'mpegts', reconnect_delay_sec: 1, restart_on_activate: false, close_when_inactive: false } });
  const state = async () => (await app.req('source.media', { sourceId: guest.sourceId })).state;
  const playing = async (ms = 15000) => {
    const from = Date.now();
    while (Date.now() - from < ms) {
      if ((await state()) === 'playing') return Date.now() - from;
      await sleep(200);
    }
    return null;
  };
  /** Records 3 s and looks at the middle of the guest picture and at the sound. */
  const record = async (tag, expected = true) => {
    await app.req('recording.start');
    await sleep(3500);
    await app.req('recording.stop');
    await sleep(2500);
    const dir = `${data}/recordings`;
    const file = readdirSync(dir).filter((f) => f.endsWith('.mkv') || f.endsWith('.mp4')).map((f) => `${dir}/${f}`).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
    const px = spawnSync(ffmpeg, ['-v', 'error', '-ss', '2', '-i', file, '-frames:v', '1', '-vf', 'crop=1280:720:0:0,scale=32:18', '-f', 'rawvideo', '-pix_fmt', 'gray', '-']).stdout;
    const audio = spawnSync(ffmpeg, ['-i', file, '-af', 'volumedetect', '-vn', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
    const bright = px?.length ? px.reduce((a, b) => a + b, 0) / px.length : 0;
    const db = Number(/mean_volume: (-?[\d.]+) dB/.exec(audio)?.[1] ?? -999);
    check(`${tag}: the guest picture is ${expected ? '' : 'not '}in the recording`, bright > 40 === expected, `mean luma ${bright.toFixed(0)}`);
    check(`${tag}: ${expected ? 'and' : 'nor is'} the guest sound`, db > -40 === expected, `mean ${db} dB`);
  };

  const first = send();
  const t1 = await playing();
  check('a caller with the passphrase is received', t1 !== null, `${t1} ms`);
  await sleep(1500);
  await record('first connection');

  first.kill(); // our own sender
  await sleep(6000);
  check('the source leaves "playing" when the guest is gone', (await state()) !== 'playing', await state());
  send();
  const t2 = await playing(20000);
  check('the guest can call again without touching the source', t2 !== null, `${t2} ms`);
  if (t2 !== null) {
    await sleep(1500);
    await record('second connection');
  }

  senders.at(-1).kill();
  await sleep(8000); // SRT gives a silent peer 5 s
  console.log(`INFO state ${await state()} 8 s after the guest left`);
  await record('after the guest left', false);
  send('wrong-passphrase-000');
  await sleep(5000);
  await record('a caller with a wrong passphrase', false);
  senders.at(-1).kill();
  await app.quit();
  const found = containing(data, SECRET);
  console.log(`INFO files holding the passphrase: ${JSON.stringify(found)}`);
} catch (e) {
  check('run', false, e.stack ?? String(e));
} finally {
  for (const s of senders) s.kill();
  if (app && app.exit === null) await app.quit();
  purgeKeys(data);
  console.log(`REMOTE_INPUT passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
