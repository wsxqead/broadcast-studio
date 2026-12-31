// Sending features that had no receiving check: congestion-driven bitrate (OUT-10), RTMP account sign-in (OUT-11),
// RIST (OUT-12), WHIP (OUT-13) and the sleep block (OUT-21). Local receivers and made-up keys only.
// Usage: node verify-protocols.mjs <new workdir>  Env: BS_PREVIEW, BS_MEDIAMTX_EXE, BS_FFMPEG_BIN, BS_DEPS_BIN
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

writeFileSync(
  `${work}/mediamtx.yml`,
  'logLevel: warn\nreadTimeout: 60s\napi: yes\napiAddress: 127.0.0.1:9967\nrtsp: no\nhls: no\nsrt: no\nrtmp: yes\nrtmpAddress: 127.0.0.1:1939\nwebrtc: yes\nwebrtcAddress: 127.0.0.1:8889\nwebrtcLocalUDPAddress: 127.0.0.1:8189\nwebrtcIPsFromInterfaces: no\nwebrtcAdditionalHosts: [127.0.0.1]\npaths:\n  all_others:\n',
);
const mtx = spawn(process.env.BS_MEDIAMTX_EXE, [`${work}/mediamtx.yml`], { stdio: 'ignore', cwd: work });
const paths = async () => (await (await fetch('http://127.0.0.1:9967/v3/paths/list')).json()).items;

// ---- a line that can be narrowed, in front of the server
let limitKbps = 0;
const relay = net.createServer((client) => {
  const server = net.connect(1939, '127.0.0.1');
  for (const s of [client, server]) s.on('error', () => undefined).on('close', () => (client.destroy(), server.destroy()));
  let due = Date.now();
  client.on('data', (chunk) => {
    server.write(chunk);
    if (!limitKbps) return;
    due = Math.max(due, Date.now() - 50) + (chunk.length * 8) / limitKbps;
    const wait = due - Date.now();
    if (wait > 5) {
      client.pause();
      setTimeout(() => client.resume(), wait);
    }
  });
  server.pipe(client);
});
await new Promise((r) => relay.listen(1938, '127.0.0.1', r));

// ---- an RTMP server that asks for an account (Adobe scheme, as librtmp implements it)
const account = { user: 'bsuser', password: `pw-${randomBytes(8).toString('hex')}`, salt: 'c2FsdA', challenge: 'Y2hhbA', opaque: 'b3Bh' };
const auth = { asked: 0, challenged: 0, accepted: 0, refused: 0, media: 0 };
const md5b64 = (s) => createHash('md5').update(s).digest('base64');
const str = (s) => Buffer.concat([Buffer.from([2, s.length >> 8, s.length & 255]), Buffer.from(s)]);
const num = (n) => {
  const b = Buffer.alloc(9);
  b.writeDoubleBE(n, 1);
  return b;
};
const obj = (o) => Buffer.concat([Buffer.from([3]), ...Object.entries(o).flatMap(([k, v]) => [Buffer.from([0, k.length]), Buffer.from(k), str(v)]), Buffer.from([0, 0, 9])]);
function message(socket, body, streamId = 0) {
  const head = Buffer.alloc(12);
  head[0] = 3;
  head.writeUIntBE(body.length, 4, 3);
  head[7] = 20;
  head.writeUInt32LE(streamId, 8);
  const parts = [head];
  for (let i = 0; i < body.length; i += 128) {
    if (i) parts.push(Buffer.from([0xc3]));
    parts.push(body.subarray(i, i + 128));
  }
  socket.write(Buffer.concat(parts));
}
const authServer = net.createServer((socket) => {
  socket.on('error', () => undefined);
  let buffer = Buffer.alloc(0);
  let shaken = 0;
  let chunkSize = 128;
  const streams = new Map();
  const command = (m) => {
    const text = m.body.toString('latin1');
    const name = text.slice(3, 3 + m.body.readUInt16BE(1));
    const tx = m.body.readDoubleBE(3 + name.length + 1);
    if (name === 'connect') {
      const at = text.indexOf('\x00\x03app\x02');
      const app = text.slice(at + 8, at + 8 + m.body.readUInt16BE(at + 6));
      const q = Object.fromEntries(app.split('?').slice(1).join('?').split('&').filter(Boolean).map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)]));
      const reject = (description) => {
        message(socket, Buffer.concat([str('_error'), num(tx), Buffer.from([5]), obj({ level: 'error', code: 'NetConnection.Connect.Rejected', description })]));
        setTimeout(() => socket.end(), 200);
      };
      if (!q.authmod) return auth.asked++, reject('[ AccessManager.Reject ] : [ code=403 need auth; authmod=adobe ] :');
      if (!q.response) return auth.challenged++, reject(`[ AccessManager.Reject ] : [ authmod=adobe ] : ?reason=needauth&user=${q.user}&salt=${account.salt}&challenge=${account.challenge}&opaque=${account.opaque}`);
      const expected = md5b64(md5b64(q.user + account.salt + account.password) + account.opaque + q.challenge);
      if (q.user !== account.user || q.response !== expected) return auth.refused++, reject('[ AccessManager.Reject ] : [ authmod=adobe ] : ?reason=authfailed');
      auth.accepted++;
      message(socket, Buffer.concat([str('_result'), num(tx), obj({ fmsVer: 'FMS/3' }), obj({ level: 'status', code: 'NetConnection.Connect.Success' })]));
    } else if (name === 'createStream') message(socket, Buffer.concat([str('_result'), num(tx), Buffer.from([5]), num(1)]));
    else if (name === 'publish') message(socket, Buffer.concat([str('onStatus'), num(0), Buffer.from([5]), obj({ level: 'status', code: 'NetStream.Publish.Start' })]), 1);
  };
  socket.on('data', (d) => {
    buffer = Buffer.concat([buffer, d]);
    if (shaken === 0 && buffer.length >= 1537) {
      const c1 = buffer.subarray(1, 1537);
      socket.write(Buffer.concat([Buffer.from([3]), Buffer.alloc(1536), c1]));
      buffer = buffer.subarray(1537);
      shaken = 1;
    }
    if (shaken === 1 && buffer.length >= 1536) {
      buffer = buffer.subarray(1536);
      shaken = 2;
    }
    while (shaken === 2 && buffer.length) {
      const fmt = buffer[0] >> 6;
      let id = buffer[0] & 63;
      let p = 1;
      if (id === 0) (id = 64 + buffer[1]), (p = 2);
      else if (id === 1) (id = 64 + buffer[1] + 256 * buffer[2]), (p = 3);
      const s = streams.get(id) ?? { length: 0, type: 0, got: [], size: 0, extended: false };
      const header = [11, 7, 3, 0][fmt];
      if (buffer.length < p + header) return;
      let { length, type, extended } = s;
      if (fmt <= 2) extended = buffer.readUIntBE(p, 3) === 0xffffff;
      if (fmt <= 1) (length = buffer.readUIntBE(p + 3, 3)), (type = buffer[p + 6]);
      p += header + (extended ? 4 : 0);
      const take = Math.min(chunkSize, length - s.size);
      if (buffer.length < p + take) return;
      Object.assign(s, { length, type, extended });
      s.got.push(Buffer.from(buffer.subarray(p, p + take)));
      s.size += take;
      buffer = buffer.subarray(p + take);
      streams.set(id, s);
      if (s.size < s.length) continue;
      const m = { type: s.type, body: Buffer.concat(s.got) };
      s.got = [];
      s.size = 0;
      if (m.type === 1) chunkSize = m.body.readUInt32BE(0);
      else if (m.type === 20) command(m);
      else if (m.type === 8 || m.type === 9) auth.media += m.body.length;
    }
  });
});
await new Promise((r) => authServer.listen(1945, '127.0.0.1', r));

// The system-wide "stay awake" request as Windows holds it (bit 0 system, bit 1 display); reading needs no rights.
writeFileSync(
  `${work}/awake.ps1`,
  'Add-Type -Namespace P -Name N -MemberDefinition \'[DllImport("powrprof.dll")] public static extern int CallNtPowerInformation(int level, System.IntPtr inb, int inl, out uint outb, int outl);\'\n$s = [uint32]0; [void][P.N]::CallNtPowerInformation(16, [IntPtr]::Zero, 0, [ref]$s, 4); $s\n',
);
const awake = () => Number(spawnSync('pwsh', ['-NoProfile', '-File', `${work}/awake.ps1`], { encoding: 'utf8' }).stdout.trim());

const until = async (fn, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (await fn()) return true;
  return false;
};
let app;
let receiver;
try {
  const before = awake();
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const cfg = await app.req('config.list');
  const profile = cfg.items.profile.find((p) => p.id === cfg.activeProfileId);
  const create = async (name, server, key, { video = {}, service = {}, rest = {} } = {}) => {
    const made = await app.req('config.create', { kind: 'streamPreset', addToProfileId: profile.id, data: { name, service: { adapter: 'custom-rtmp', settings: { server, ...service } }, video: { width: 640, height: 360, bitrateKbps: 1500, keyintSec: 2, ...video }, ...rest } });
    await app.req('secret.set', { presetId: made.id, value: key });
    await sleep(1500);
    return made.id;
  };
  const out = async (id) => (await app.req('output.list')).outputs.find((o) => o.id === id);
  const start = async (id) => {
    await app.req('output.start', { id });
    return until(async () => (await out(id)).state === 'Streaming');
  };
  const stop = async (id) => {
    await app.raw('output.stop', { id });
    await until(async () => ['Idle', 'Error', 'Failed', 'Stopped'].includes((await out(id)).state), 40000);
    await sleep(1000);
  };
  const log = () => readFileSync(`${data}/logs/desktop.log`, 'utf8');

  // ---- OUT-10
  const dbr = await create('dbr', 'rtmp://127.0.0.1:1938/live', 'bs-dbr-key', { video: { width: 1280, height: 720, bitrateKbps: 4000, encoderMode: 'own' }, rest: { network: { dynamicBitrate: true } } });
  check('dynamic bitrate channel starts', await start(dbr), JSON.stringify((await out(dbr)).lastError));
  await sleep(5000);
  const during = awake();
  const lowered = () => [...log().matchAll(/bitrate decreased to: (\d+)/g)].map((m) => Number(m[1]));
  check('an open line keeps about the set bitrate', lowered().every((v) => v >= 3600), lowered().join());
  limitKbps = 1500;
  await until(async () => lowered().some((v) => v <= 1500), 45000);
  check('on a narrow line the encoder is turned down towards it', lowered().length > 0 && Math.min(...lowered()) <= 2000, lowered().join(' '));
  await sleep(8000);
  const a = await out(dbr);
  await sleep(6000);
  const b = await out(dbr);
  check('and the stream stays up', b.state === 'Streaming' && b.bytesTotal > a.bytesTotal, `${a.bytesTotal} → ${b.bytesTotal} drop ${a.droppedFrames} → ${b.droppedFrames}`);
  limitKbps = 0;
  const raised = () => [...log().matchAll(/bitrate increased to: (\d+)/g)].map((m) => Number(m[1]));
  await until(async () => raised().length > 0, 60000);
  check('when the line opens it is turned up again', raised().length > 0, raised().join(' '));
  await stop(dbr);
  const after = awake();
  check('the PC is asked to stay awake only while sending', (before & 1) === 0 && (during & 1) === 1 && (after & 1) === 0, `before ${before}, sending ${during}, after ${after}`);

  // ---- OUT-11
  const good = await create('auth', 'rtmp://127.0.0.1:1945/live', 'bs-auth-key', { service: { username: account.user } });
  await app.req('secret.set', { presetId: good, value: account.password, kind: 'password' });
  await sleep(1500);
  check('a server that asks for an account is signed in to', await start(good), JSON.stringify({ ...auth, e: (await out(good)).lastError }));
  await sleep(4000);
  check('and receives the stream', auth.accepted >= 1 && auth.media > 100000, JSON.stringify(auth));
  await stop(good);
  account.password = 'something-else';
  const accepted = auth.accepted;
  await app.req('output.start', { id: good });
  await until(async () => auth.refused > 0, 20000);
  await sleep(1500);
  check('a wrong password does not go on air', auth.refused > 0 && auth.accepted === accepted && (await out(good)).state !== 'Streaming', `${auth.refused} ${(await out(good)).state}`);
  await stop(good);

  // ---- OUT-12 RIST to a RIST receiver (the FFmpeg that comes with OBS's build tools)
  const file = `${work}/rist.ts`;
  receiver = spawn(`${process.env.BS_DEPS_BIN}/ffmpeg.exe`, ['-v', 'error', '-y', '-i', 'rist://@127.0.0.1:9712', '-t', '8', '-c', 'copy', '-f', 'mpegts', file], { stdio: 'ignore' });
  await sleep(1000);
  const rist = await create('rist', 'rist://127.0.0.1:9712', 'bs-rist-unused');
  const up = await start(rist);
  await until(async () => receiver.exitCode !== null, 30000);
  await stop(rist);
  const probe = JSON.parse(spawnSync(`${process.env.BS_DEPS_BIN}/ffprobe.exe`, ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', file], { encoding: 'utf8' }).stdout || '{}').streams ?? [];
  check('a RIST receiver gets H.264 and AAC', up && probe.map((s) => s.codec_name).sort().join() === 'aac,h264' && Number(probe.find((s) => s.codec_name === 'h264')?.nb_read_frames) > 100, `${existsSync(file) ? statSync(file).size : 0} B ${probe.map((s) => `${s.codec_name}:${s.nb_read_frames}`).join(' ')}`);

  // ---- OUT-13 WHIP to a WHIP server
  for (const layers of [1, 3]) {
    const path = `whip${layers}`;
    const id = await create(path, `http://127.0.0.1:8889/${path}/whip`, `bs-whip-token${layers}`, { video: { width: 1280, height: 720, bitrateKbps: 3000, ...(layers > 1 ? { simulcastLayers: layers } : {}) } });
    const live = await start(id);
    await sleep(6000);
    const got = (await paths()).find((p) => p.name === path);
    check(`a WHIP server takes the stream${layers > 1 ? ' with three simulcast layers offered' : ''}`, live && got?.ready && got.tracks.includes('H264') && got.tracks.includes('Opus') && got.bytesReceived > 200000, `${(await out(id)).state} ${JSON.stringify(got?.tracks)} ${got?.bytesReceived} ${JSON.stringify((await out(id)).lastError)}`);
    await stop(id);
  }

  check('closes normally', (await app.quit()) === 0, `${app.exit}`);
  check('no key or password is in the log', !new RegExp(`bs-(dbr|auth|whip)|${account.user}:|pw-[0-9a-f]{16}`).test(log()));
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  receiver?.kill();
  mtx.kill();
  relay.close();
  authServer.close();
  if (app) purgeKeys(data);
  console.log(`CYCLE5_PROTOCOLS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
