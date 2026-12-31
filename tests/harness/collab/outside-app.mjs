// Outside access from the program: settings typed in the panel, the check, a room with an HTTPS invite link and the
// host's call, and nothing left listening afterwards. The test certificate is not trusted by anything, which the
// program must say. Env: BS_PREVIEW, BS_OPENSSL. Usage: node outside-app.mjs <new workdir>
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { bestAddress } from '../../../apps/collab-server/src/network.mjs';
import { launch, purgeKeys } from '../desktop/wp1/app.mjs';
import { checker, sleep } from './lib.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const pki = `${work}/pki`;
const data = `${work}/data`;
const { check, done } = checker();
mkdirSync(pki, { recursive: true });
writeFileSync(`${pki}/leaf.ext`, 'subjectAltName=DNS:onframe.test\n');
const OPENSSL = process.env.BS_OPENSSL ?? 'C:/Program Files/Git/mingw64/bin/openssl.exe';
const made = spawnSync(OPENSSL, 'req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=onframe.test -addext subjectAltName=DNS:onframe.test -keyout leaf.key -out leaf.pem'.split(' '), { cwd: pki });
const lan = bestAddress();
const listening = (port, host = lan) => new Promise((r) => {
  const s = connect(port, host, () => { s.destroy(); r(true); });
  s.on('error', () => r(false));
  s.setTimeout(1000, () => { s.destroy(); r(false); });
});
let app;
const click = (selector) => app.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e || e.disabled) return false; e.click(); return true; })()`);
const text = (selector) => app.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ''`);
const value = (selector) => app.evaluate(`document.querySelector(${JSON.stringify(selector)})?.value ?? ''`);
const type = (testid, v) => app.evaluate(`(() => { const e = document.querySelector('[data-testid=${testid}]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(v)}); e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
const until = async (fn, ms = 40000) => {
  for (let t = 0; t < ms; t += 500) {
    if (await fn().catch(() => false)) return true;
    await sleep(500);
  }
  return false;
};

try {
  check('a test certificate is made', made.status === 0);
  app = await launch(data, { port: 9224 });
  await sleep(3000);
  await app.evaluate(`(async () => {
    for (const b of document.querySelectorAll('.topbar__menus button')) {
      b.click(); await new Promise((r) => setTimeout(r, 200));
      const item = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.includes('합동 방송'));
      if (item) { item.click(); return true; }
      b.click(); await new Promise((r) => setTimeout(r, 100));
    }
    return false; })()`);
  await sleep(2000);
  await app.evaluate(`document.querySelector('[data-testid=collab-panel] details').open = true`);
  const bad = await app.req('collab.set', { external: { enabled: true, host: 'a/b' } }).then(() => 'accepted', (e) => String(e.message ?? e));
  check('a malformed domain is not stored', bad !== 'accepted', bad);
  await click('[data-testid=access-enabled]');
  await sleep(300);
  await type('access-host', 'onframe.test');
  await type('access-cert', `${pki}/leaf.pem`);
  await type('access-key', `${pki}/leaf.key`);
  await type('access-port', '7543');
  await type('access-turnTlsPort', '5449');
  await click('[data-testid=access-check]');
  const reported = await until(async () => (await text('[data-testid=access-report]')).includes('onframe.test'));
  const report = await text('[data-testid=access-report]');
  check('the check shows the address, that the certificate is not trusted, and how far it reaches', reported && report.includes(lan) && report.includes('확인할 수 없습니다') && report.includes('같은 네트워크'), report.slice(0, 200));
  check('the ports to open are listed', report.includes('7543/TCP') && report.includes('443/TCP → 5449'), '');
  const listed = await app.evaluate(`[...document.querySelectorAll('[data-testid=access-lanIp] option')].map((o) => o.textContent).join('|')`);
  check('this PC\'s addresses are offered, VPN and virtual ones marked', listed.includes(lan) && (listed.match(/VPN·가상/g) ?? []).length >= 1, listed);
  await sleep(2000);
  check('after the check with no room, the server is off again', !(await app.req('collab.get')).running && !(await listening(7543)) && !(await listening(7890, '127.0.0.1')));

  await until(() => click('[data-testid=collab-create]'));
  const made2 = await until(async () => (await value('[data-testid=collab-invite]')).startsWith('https://onframe.test:7543/join#') && (await text('[data-testid=collab-call]')).includes('연결됨'));
  check('a room has an HTTPS invite link and the host is in the call', made2, `${(await value('[data-testid=collab-invite]')).split('#')[0]} ${await text('[data-testid=collab-call]')}`);
  check('the outside door listens while the room is open', (await listening(7543)) && !(await listening(7880)));
  await click('[data-testid=collab-close-room]');
  await until(async () => !(await app.req('collab.get')).running);
  await sleep(2000);
  const left = await Promise.all([listening(7543), listening(5449), listening(7890, '127.0.0.1'), listening(7880, '127.0.0.1')]);
  check('closing the room closes every port', left.every((x) => !x), left.join());
  check('the program closes normally', (await app.quit()) === 0, `${app.exit}`);
  app = undefined;
  purgeKeys(data);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  rmSync(pki, { recursive: true, force: true });
}
process.exit(done('COLLAB_OUTSIDE_APP') ? 1 : 0);
