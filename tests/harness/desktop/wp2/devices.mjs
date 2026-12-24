// Capture card plugins (WP2) on a PC without cards or drivers: OBS's plugins decline to register, so the two
// source types are listed as unavailable, the plugins are tried and the program closes normally. It says
// nothing about real hardware.
// Usage: node devices.mjs <new workdir>  Env: BS_PREVIEW
import { readFileSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const data = `${process.argv[2].replaceAll('\\', '/')}/data`;
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
let app;
try {
  app = await launch(data);
  const types = (await app.req('source.types')).types;
  for (const category of ['decklink', 'aja']) {
    const type = types.find((t) => t.category === category);
    check(`${category}: listed, unavailable without its driver`, type?.available === false, JSON.stringify(type));
  }
  await sleep(1500);
  await app.quit();
  check('closes normally', app.exit === 0, `${app.exit}`);
  const log = readFileSync(`${data}/logs/desktop.log`, 'utf8');
  check('both plugins were tried', /aja\.dll/.test(log) && /decklink\.dll/.test(log));
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`DEVICES passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
