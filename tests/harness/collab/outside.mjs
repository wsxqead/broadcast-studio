// The external door on this PC: HTTPS and WSS with a certificate that is really verified (a throw-away CA that
// only this test process trusts; nothing is added to Windows), TURN, WHIP and SRT, and that the host's own calls
// are refused from outside. No firewall or router setting is touched. Env: BS_FFMPEG_BIN, BS_OPENSSL, BS_EDGE.
// Usage: node outside.mjs <new workdir>
import { spawn, spawnSync } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect as netConnect } from 'node:net';
import { randomBytes } from 'node:crypto';
import { connect as tlsConnect } from 'node:tls';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../../../apps/collab-server/src/config.mjs';
import { externalStatus, route } from '../../../apps/collab-server/src/external.mjs';
import { bestAddress, listAddresses } from '../../../apps/collab-server/src/network.mjs';
import { startServer } from '../../../apps/collab-server/src/server.mjs';
import { browser, checker, FFMPEG, joinAs, sleep } from './lib.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const OPENSSL = process.env.BS_OPENSSL ?? 'C:/Program Files/Git/mingw64/bin/openssl.exe';
const pki = `${work}/pki`;
const NAME = 'onframe.test';

if (!process.env.NODE_EXTRA_CA_CERTS) {
  mkdirSync(pki, { recursive: true });
  const ssl = (args) => {
    const r = spawnSync(OPENSSL, args.split(' '), { cwd: pki, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`openssl ${args}: ${r.stderr}`);
  };
  writeFileSync(`${pki}/leaf.ext`, 'subjectAltName=DNS:onframe.test\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n');
  ssl('req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=OnframeTestCA -keyout ca.key -out ca.pem');
  ssl('req -newkey rsa:2048 -nodes -subj /CN=onframe.test -keyout leaf.key -out leaf.csr');
  ssl('x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 2 -extfile leaf.ext -out leaf.pem');
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), work], { stdio: 'inherit', env: { ...process.env, NODE_EXTRA_CA_CERTS: `${pki}/ca.pem` } });
  rmSync(pki, { recursive: true, force: true }); // the test CA and its keys do not stay
  process.exit(r.status ?? 1);
}

const { check, done } = checker();
const lan = bestAddress();
const external = { enabled: true, host: NAME, port: 7543, cert: `${pki}/leaf.pem`, key: `${pki}/leaf.key`, lanIp: lan, turnUdpPort: 3578, turnTlsPort: 5449, relayPortStart: 31000, relayPortEnd: 31050 };
const ports = { port: 7990, livekit: { port: 7980, tcpPort: 7981, udpPort: 7982 }, relay: { srtPort: 8990, rtmpPort: 1996, whipPort: 8989, whipUdpPort: 8289, apiPort: 9996 } };
const config = (over = {}) => loadConfig(`${work}/server`, { ...ports, external: { ...external, ...over } });
const listening = (host, port) => new Promise((r) => {
  const s = netConnect(port, host, () => { s.destroy(); r(true); });
  s.on('error', () => r(false));
  s.setTimeout(1000, () => { s.destroy(); r(false); });
});
/** A TURN allocation without a password: a TURN server answers 401 (error response 0x0113). */
const allocate = () => Buffer.concat([Buffer.from([0, 3, 0, 8, 0x21, 0x12, 0xa4, 0x42]), randomBytes(12), Buffer.from([0, 0x19, 0, 4, 17, 0, 0, 0])]);

const list = listAddresses({
  'VPN - corp': [{ family: 'IPv4', address: '10.9.0.2', netmask: '255.255.255.255', mac: '00:00:00:00:00:00' }],
  'vEthernet (WSL)': [{ family: 'IPv4', address: '172.18.0.1', netmask: '255.255.240.0', mac: '00:15:5d:00:00:01' }],
  '이더넷': [{ family: 'IPv4', address: '192.168.0.20', netmask: '255.255.255.0', mac: 'a8:a1:59:00:00:01' }],
});
check('a VPN or virtual machine adapter is not offered before the network card', list[0].address === '192.168.0.20' && list[1].virtual && list[2].virtual, list.map((a) => a.address).join());
check('this PC: the address chosen is a network card', listAddresses()[0].virtual === false, `${lan}; others ${listAddresses().slice(1).map((a) => a.address).join()}`);
check('".." cannot reach another program through the signal path', route('/rtc/../twirp/x').to === '' && route('/rtc/v1?x=1').to === 'signal');

for (const [name, over, code] of [
  ['another name in the certificate', { host: 'example.com' }, 'cert_host'],
  ['a missing key file', { key: `${pki}/none.key` }, 'cert_unreadable'],
  ['a key of another certificate', { key: `${pki}/ca.key` }, 'cert_invalid'],
  ['an address this PC does not have', { lanIp: '10.255.0.1' }, 'lan_ip'],
]) {
  const bad = config(over);
  check(`${name} keeps the server local and says why`, !bad.external.active && bad.external.problems.includes(code) && bad.publicUrl === 'http://127.0.0.1:7990', bad.external.problems.join());
}

const cfg = config();
let app;
const pages = [];
const base = `https://${NAME}:${external.port}`;
// The door listens on the network card's address only; the name in the certificate (which no DNS knows) is verified.
const { request } = await import('node:https');
const outside = (method, path, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = request({ host: lan, port: external.port, servername: NAME, method, path, headers: { host: `${NAME}:${external.port}`, ...headers } }, (res) => {
    let text = '';
    res.on('data', (c) => (text += c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: () => JSON.parse(text) }));
  });
  req.on('error', reject);
  req.end(body);
});
const host = async (method, path, body) => {
  const res = await fetch(`${cfg.localUrl}/api${path}`, { method, headers: { authorization: `Bearer ${cfg.secrets.hostKey}` }, body: body ? JSON.stringify(body) : undefined });
  return res.json();
};

try {
  app = await startServer(cfg);
  const st = (await host('GET', '/status')).external;
  check('the door opens and its certificate verifies', st.active && st.trusted === true && st.url === base, `${st.trusted} ${st.trustError ?? ''}`);
  check('LiveKit signalling stays on this computer', (await listening('127.0.0.1', 7980)) && !(await listening(lan, 7980)));
  check('the plain HTTP server stays on this computer', !(await listening(lan, 7990)));
  const page = await outside('GET', '/join');
  check('the join page comes over HTTPS', page.status === 200 && page.text.includes('<div'), `${page.status}`);
  let refused = '';
  await outside('GET', '/join', { headers: {} });
  await new Promise((r) => {
    const s = tlsConnect({ host: lan, port: external.port, servername: 'wrong.example', rejectUnauthorized: true }, () => { s.end(); r(); });
    s.on('error', (e) => { refused = e.code; r(); });
  });
  check('verification is on: another name is refused', refused === 'ERR_TLS_CERT_ALTNAME_INVALID', refused);
  const auth = { authorization: `Bearer ${cfg.secrets.hostKey}` };
  const hostCalls = [await outside('POST', '/api/rooms', { headers: auth, body: '{}' }), await outside('GET', '/api/status', { headers: auth }), await outside('POST', '/api/admin/stop', { headers: auth }), await outside('POST', '/internal/mtx-auth', { body: '{}' }), await outside('POST', '/api/source', { body: '{}' })];
  check("the host's calls do not exist from outside, even with the host key", hostCalls.every((r) => r.status === 404 || r.status === 405), hostCalls.map((r) => r.status).join());
  check('LiveKit admin calls are not passed on', (await outside('POST', '/twirp/livekit.RoomService/ListRooms', { body: '{}' })).status !== 200);

  const room = await host('POST', '/rooms', { name: 'outside', hostName: 'h' });
  check('the invite link is the HTTPS address, the host and its sources stay local', room.inviteUrl.startsWith(`${base}/join#`) && room.host.url === 'ws://127.0.0.1:7980', `${room.host.url}`);
  const code = room.inviteUrl.split('#')[1];
  const g = (await outside('POST', '/api/join', { body: JSON.stringify({ code, name: 'far', kind: 'external' }) })).json();
  await host('POST', `/rooms/${room.id}/participants/${g.participantId}/approve`);
  await host('POST', `/rooms/${room.id}/participants/${g.participantId}/relay`);
  const mine = (await outside('GET', `/api/me/${g.roomId}/${g.participantId}`, { headers: { 'x-ticket': g.ticket } })).json();
  check('a guest is given wss and encrypted outside-program addresses', mine.url === `wss://${NAME}:${external.port}` && mine.relay.whip.startsWith(base) && mine.relay.rtmp === '' && mine.relay.srt.includes('passphrase='), mine.url);

  // WSS to LiveKit through the door: a verified TLS connection upgraded to the signal socket.
  const upgrade = await new Promise((resolve) => {
    const req = request({ host: lan, port: external.port, servername: NAME, path: `/rtc?access_token=${mine.token}&protocol=15&sdk=js&version=2.0.0`, headers: { host: `${NAME}:${external.port}`, connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': randomBytes(16).toString('base64') } });
    req.on('upgrade', (res, socket, head) => {
      const got = (data) => { socket.destroy(); resolve({ status: res.statusCode, bytes: data.length }); };
      if (head.length) got(head);
      else socket.once('data', got);
    });
    req.on('response', (res) => resolve({ status: res.statusCode, bytes: 0 }));
    req.on('error', (e) => resolve({ status: e.code }));
    req.end();
  });
  check('WSS reaches LiveKit through the door and it answers the join', upgrade.status === 101 && upgrade.bytes > 20, JSON.stringify(upgrade));

  // TURN
  const udp = await new Promise((resolve) => {
    const s = createSocket('udp4');
    const timer = setTimeout(() => { s.close(); resolve('no answer'); }, 3000);
    s.on('message', (m) => { clearTimeout(timer); s.close(); resolve(m.readUInt16BE(0)); });
    s.send(allocate(), external.turnUdpPort, lan);
  });
  check('TURN over UDP answers and asks for a password', udp === 0x0113, `${udp}`);
  const tls = await new Promise((resolve) => {
    const s = tlsConnect({ host: lan, port: external.turnTlsPort, servername: NAME, rejectUnauthorized: true }, () => s.write(allocate()));
    s.once('data', (m) => { s.destroy(); resolve(m.readUInt16BE(0)); });
    s.on('error', (e) => resolve(e.code));
    s.setTimeout(3000, () => { s.destroy(); resolve('no answer'); });
  });
  check('TURN over TLS shows the same certificate and answers', tls === 0x0113, `${tls}`);

  // Media that can only go through TURN. The browser does not trust the test CA, so for this part only, the page
  // is taken from the loopback server and its signal address is rewritten to loopback.
  const forced = `(() => {
    const W = WebSocket;
    window.WebSocket = class extends W { constructor(u, p) { super(String(u).replace('wss://${NAME}:${external.port}', 'ws://127.0.0.1:7980'), p); } };
    const R = RTCPeerConnection;
    window.__pcs = [];
    const relay = (c) => ({ ...c, iceTransportPolicy: 'relay' });
    window.RTCPeerConnection = class extends R {
      constructor(c, ...a) { super(relay(c), ...a); window.__pcs.push(this); }
      setConfiguration(c) { super.setConfiguration(relay(c)); }
    };
  })()`;
  const guest = await browser(work, 0, 'about:blank');
  pages.push(guest);
  await guest.send('Page.addScriptToEvaluateOnNewDocument', { source: forced });
  await guest.navigate(`${cfg.localUrl}/join#${code}`);
  await joinAs(guest, 'relayed');
  let waiting;
  for (let i = 0; i < 40 && !waiting; i++) {
    await sleep(250);
    waiting = (await host('GET', `/rooms/${room.id}`)).participants.find((p) => p.name === 'relayed');
  }
  await host('POST', `/rooms/${room.id}/participants/${waiting.id}/approve`);
  let seen;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    seen = (await host('GET', `/rooms/${room.id}`)).participants.find((p) => p.id === waiting.id);
    if (seen.tracks?.some((t) => t.width > 0)) break;
  }
  await sleep(3000);
  const pair = await guest.evaluate(`(async () => {
    const out = [];
    for (const pc of window.__pcs) {
      const s = await pc.getStats();
      for (const r of s.values()) if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') out.push({ type: s.get(r.localCandidateId)?.candidateType, protocol: s.get(r.localCandidateId)?.relayProtocol, sent: r.bytesSent });
    }
    return out;
  })()`);
  check('with direct media forbidden, camera and microphone go through TURN', seen?.tracks?.length >= 2 && pair.length > 0 && pair.every((p) => p.protocol === 'udp') && // set only for a path through the TURN server
     pair.some((p) => p.sent > 50000), JSON.stringify({ tracks: seen?.tracks?.length, pair }));
  await guest.close();
  pages.pop();

  // WHIP through the door: the offer of a real browser, posted over verified HTTPS.
  const sender = await browser(work, 1, `${cfg.localUrl}/join`);
  pages.push(sender);
  await sleep(1000);
  const offer = await sender.evaluate(`(async () => {
    const pc = (window.__whip = new RTCPeerConnection());
    const media = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    for (const t of media.getTracks()) pc.addTransceiver(t, { direction: 'sendonly' });
    const h264 = RTCRtpSender.getCapabilities('video').codecs.filter((c) => c.mimeType === 'video/H264');
    pc.getTransceivers().find((t) => t.sender.track.kind === 'video').setCodecPreferences(h264);
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((r) => { if (pc.iceGatheringState === 'complete') r(); else pc.onicegatheringstatechange = () => pc.iceGatheringState === 'complete' && r(); });
    return pc.localDescription.sdp;
  })()`);
  const whipPath = new URL(mine.relay.whip).pathname;
  const answer = await outside('POST', whipPath, { headers: { authorization: `Bearer ${mine.relay.whipToken}`, 'content-type': 'application/sdp' }, body: offer });
  if (answer.status === 201) await sender.evaluate(`window.__whip.setRemoteDescription({ type: 'answer', sdp: ${JSON.stringify(answer.text)} })`);
  let external1;
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    external1 = (await host('GET', `/rooms/${room.id}`)).participants.find((p) => p.id === g.participantId).external;
    if (external1?.receiving && external1.bytes > 40000) break;
  }
  check('WHIP over HTTPS delivers to the relay', answer.status === 201 && external1?.receiving === true && external1.bytes > 40000, `${answer.status} ${JSON.stringify(external1)}`);
  const bad = await outside('POST', whipPath, { headers: { authorization: 'Bearer x:y', 'content-type': 'application/sdp' }, body: offer });
  check('WHIP with a wrong token is refused', bad.status === 401 || bad.status === 400, `${bad.status}`);
  await sender.close();
  pages.pop();
  await sleep(1500);

  // SRT on the network card: encrypted, and refused without the passphrase.
  const send = (url) => spawn(FFMPEG, ['-v', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=s=640x360:r=30', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '30', '-pix_fmt', 'yuv420p', '-t', '12', '-f', 'mpegts', url], { stdio: 'ignore' });
  const probe = send(mine.relay.srt.replace(/&passphrase=[^&]+/, ''));
  const plain = await new Promise((r) => { probe.on('exit', r); setTimeout(() => { probe.kill(); r('still sending'); }, 8000); });
  check('SRT without the passphrase is refused', plain !== 'still sending' && plain !== 0, `${plain}`);
  const srt = send(mine.relay.srt);
  await sleep(4000);
  // Not spawnSync: the relay asks this very process whether the reader may, so it must stay free to answer.
  const run = (exe, args) => new Promise((r) => {
    const p = spawn(exe, args);
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => p.kill(), 15000);
    p.on('close', () => { clearTimeout(timer); r({ stdout, stderr }); });
  });
  const read = await run(FFMPEG.replace('ffmpeg.exe', 'ffprobe.exe'), ['-v', 'error', '-show_entries', 'stream=codec_name,width', '-of', 'csv=p=0', mine.relay.srt.length ? (await host('GET', `/rooms/${room.id}`)).participants.find((p) => p.id === g.participantId).relay.hostRead : '']);
  check('SRT with the passphrase arrives and the host reads it', (read.stdout ?? '').includes('h264,640'), (read.stdout || read.stderr || '').trim().replace(/streamid=\S+/g, 'streamid=…').slice(-300));
  srt.kill();

  // Ending: the room, then the server.
  await host('DELETE', `/rooms/${room.id}`);
  check("a closed room's ticket no longer works", (await outside('GET', `/api/me/${g.roomId}/${g.participantId}`, { headers: { 'x-ticket': g.ticket } })).json().status === 'closed');
  app.stop();
  app = undefined;
  await sleep(1500);
  const left = await Promise.all([[lan, external.port], ['127.0.0.1', 7990], ['127.0.0.1', 7980], [lan, external.turnTlsPort], ['127.0.0.1', 8989]].map(([h, p]) => listening(h, p)));
  check('stopping the server closes every port it opened', left.every((x) => !x), left.join());

  const noDoor = loadConfig(`${work}/plain`, ports);
  check('without outside access nothing changes', noDoor.publicUrl === 'http://127.0.0.1:7990' && noDoor.livekit.publicWsUrl === 'ws://127.0.0.1:7980' && !noDoor.external.active);
  const wan = config({ publicIp: '203.0.113.5' });
  const shared = config({ publicIp: '100.72.1.1' });
  check('a router address is offered for media; carrier NAT is called out', wan.livekit.nodeIp === '203.0.113.5' && (await externalStatus(wan)).reach === 'forward' && (await externalStatus(shared)).reach === 'cgnat');
  const busy = (await import('node:net')).createServer().listen(external.turnTlsPort);
  app = await startServer(wan);
  const warned = (await externalStatus(wan, app.door));
  check('a taken TURN port leaves that part out and says so', warned.warnings.includes('turn_tls_busy') && warned.turn.tls === 0 && warned.turn.udp === external.turnUdpPort, warned.warnings.join());
  busy.close();
  check('the server starts with a router address configured', (await externalStatus(wan, app.door)).active === true);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  for (const p of pages) await p.close();
  app?.stop();
  await sleep(1000);
}
done('COLLAB_OUTSIDE');
