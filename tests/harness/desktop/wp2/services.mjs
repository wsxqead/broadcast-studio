// The service list (WP2): bundled with the program, RTMP/RTMPS servers only, and picking one fills the server
// field of a new channel. Usage: node services.mjs <new workdir>  Env: BS_PREVIEW
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
let app;
try {
  app = await launch(data);
  const { services } = await app.req('service.list');
  const urls = services.flatMap((s) => s.servers.map((x) => x.url));
  check('the list has services', services.length > 20, `${services.length}`);
  check('only RTMP and RTMPS addresses', urls.length > 0 && urls.every((u) => /^rtmps?:\/\//.test(u)), `${urls.length}`);
  const names = services.map((s) => s.name);
  check('YouTube, CHZZK and SOOP are in it', ['YouTube - RTMPS', 'CHZZK', 'SOOP'].every((n) => names.includes(n)));
  const click = (sel) => app.evaluate(`(document.querySelector(${JSON.stringify(sel)})?.click(), !!document.querySelector(${JSON.stringify(sel)}))`);
  let opened = await click('[data-testid=rail-add]');
  if (!opened) opened = await app.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((e) => /채널 추가|Add channel/.test(e.textContent + (e.getAttribute('aria-label') ?? ''))); b?.click(); return !!b; })()`);
  await sleep(500);
  await click('[data-testid=platform-card-custom-rtmp]');
  await sleep(800);
  const filled = await app.evaluate(`(async () => {
    const s = document.querySelector('[data-testid=service-select]');
    if (!s) return 'no list';
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'CHZZK');
    s.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    return document.querySelector('[data-testid=channel-add-server]').value;
  })()`);
  check('picking a service fills the server field', opened && /^rtmps?:\/\//.test(filled), `${opened} ${filled}`);
  await app.quit();
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`SERVICES passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
