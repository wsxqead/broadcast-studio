// OUT-02 RTMPS against a local MediaMTX.
//  - with a certificate the PC already trusts (BS_RTMPS_CERT, BS_RTMPS_KEY = PEM files with the full chain,
//    BS_RTMPS_HOST = its name, resolving to this PC: 127.0.0.1 or its LAN address): the stream must arrive.
//  - without them: a self-signed certificate is made and the program must refuse it.
// Nothing is added to the PC's certificate store and verification is never switched off.
// Usage: node rtmps.mjs <new workdir>   Env: BS_PREVIEW, BS_MEDIAMTX_EXE, and the above or BS_OPENSSL
import { spawn, spawnSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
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

const trusted = !!process.env.BS_RTMPS_CERT;
const host = trusted ? process.env.BS_RTMPS_HOST : '127.0.0.1';
const address = (await lookup(host, { family: 4 })).address;
if (!/^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address)) throw new Error(`${host} must resolve to this PC, not ${address}`);
if (trusted) {
  copyFileSync(process.env.BS_RTMPS_CERT, `${work}/cert.pem`);
  copyFileSync(process.env.BS_RTMPS_KEY, `${work}/key.pem`);
} else {
  const made = spawnSync(process.env.BS_OPENSSL ?? 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${work}/key.pem`, '-out', `${work}/cert.pem`, '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1']);
  if (made.status !== 0) throw new Error(`openssl: ${made.stderr ?? made.error}`);
}
writeFileSync(`${work}/mediamtx.yml`, `logLevel: info\nlogDestinations: [file]\nlogFile: mediamtx.log\napi: true\napiAddress: 127.0.0.1:9967\nrtsp: false\nhls: false\nwebrtc: false\nsrt: false\nrtmp: true\nrtmpEncryption: "strict"\nrtmpsAddress: ${address}:1938\nrtmpServerKey: key.pem\nrtmpServerCert: cert.pem\npaths:\n  all_others:\n`);
const mtx = spawn(process.env.BS_MEDIAMTX_EXE, ['mediamtx.yml'], { cwd: work, stdio: 'ignore' });
const received = async () => {
  try {
    const items = (await (await fetch('http://127.0.0.1:9967/v3/paths/list')).json()).items;
    return items.some((p) => p.ready);
  } catch {
    return false;
  }
};

let app;
try {
  await sleep(1500);
  if (mtx.exitCode !== null) throw new Error('MediaMTX did not start (see mediamtx.log)');
  app = await launch(data, { args: ['--dev-template'] });
  const output = (await app.req('output.list')).outputs[0];
  const preset = (await app.req('config.list')).items.streamPreset.find((p) => output.name.startsWith(p.name));
  const service = { ...preset.service, settings: { ...preset.service.settings, server: `rtmps://${host}:1938/live` } };
  await app.req('config.update', { kind: 'streamPreset', id: preset.id, data: { service } });
  await app.req('secret.set', { presetId: preset.id, value: 'rtmps-test-key' });
  await app.req('output.start', { id: output.id });
  let arrived = false;
  for (let i = 0; i < 40 && !arrived; i++) {
    await sleep(500);
    arrived = await received();
  }
  const state = (await app.req('output.list')).outputs.find((o) => o.id === output.id).state;
  if (trusted) check('a trusted certificate: the stream arrives over RTMPS', arrived && state === 'Streaming', state);
  else check('a self-signed certificate is refused: nothing arrives', !arrived && state !== 'Streaming', state);
  await app.req('output.stopAll');
  await sleep(2000);
  check('closes normally', (await app.quit()) === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  mtx.kill();
  if (app) purgeKeys(data);
  console.log(`CYCLE5_RTMPS ${trusted ? 'trusted' : 'refusal'} passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
