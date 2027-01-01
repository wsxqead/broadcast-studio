// ENV-04 / ENV-09: every panel detached into its own window, and what assistive software gets there and in the
// settings dialog: no control without a name, and the keyboard reaches them. A screen reader itself is not run.
// Usage: node docks-a11y.mjs <new workdir>   Env: BS_PREVIEW
import { mkdirSync } from 'node:fs';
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
const ROLES = ['button', 'combobox', 'textbox', 'slider', 'checkbox', 'radio', 'spinbutton', 'menuitem', 'tab', 'switch'];
const PORT = 9223;

/** A minimal CDP connection to one of our other windows. */
async function pageOf(query) {
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page' && t.url.includes(query));
    if (!target) await sleep(250);
  }
  if (!target) return null;
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); };
  const cdp = (method, params) => new Promise((r) => { const i = ++id; waiting.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { cdp, close: () => ws.close() };
}

/** Controls assistive software would meet, and those among them without a name. */
async function controls(cdp) {
  const { result } = await cdp('Accessibility.getFullAXTree', {});
  const all = result.nodes.filter((n) => !n.ignored && ROLES.includes(n.role?.value));
  return { count: all.length, nameless: all.filter((n) => !String(n.name?.value ?? '').trim()).map((n) => n.role.value) };
}

/** Presses Tab a few times: how many different elements get the focus. */
async function tabStops(cdp, presses = 8) {
  const seen = new Set();
  for (let i = 0; i < presses; i++) {
    for (const type of ['rawKeyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    const { result } = await cdp('Runtime.evaluate', { returnByValue: true, expression: `(() => { const e = document.activeElement; if (!e || e === document.body) return ''; return [...document.querySelectorAll('*')].indexOf(e).toString(); })()` });
    if (result.result.value) seen.add(result.result.value);
  }
  return seen.size;
}

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const panel of ['channels', 'scenes', 'sources', 'mixer', 'controls', 'stats']) {
    await app.req('panel.open', { panel, title: panel });
    const page = await pageOf(`panel=${panel}`);
    await sleep(1200);
    const listed = (await app.req('panel.list')).panels.some((p) => p.panel === panel);
    const found = page ? await controls(page.cdp) : { count: 0, nameless: ['no page'] };
    const stops = page && found.count ? await tabStops(page.cdp) : 0;
    check(`${panel} detached: a window of its own, every control named`, !!page && listed && found.nameless.length === 0, `${found.count} controls, unnamed: ${found.nameless.join() || 'none'}`);
    if (found.count) check(`${panel} detached: the keyboard reaches its controls`, stops >= Math.min(2, found.count), `${stops} stops`);
    page?.close();
    await app.req('panel.close', { panel });
    await sleep(500);
    check(`${panel}: closes again`, !(await app.req('panel.list')).panels.some((p) => p.panel === panel));
  }

  // ---- the settings dialog (with a channel of a linkable service, for the account panel)
  await app.evaluate(`document.querySelector('[data-testid=tool-settings]').click()`);
  await sleep(1000);
  const tabs = await app.evaluate(`document.querySelectorAll('[role=dialog] [role=tab]').length`);
  const bad = [];
  let total = 0;
  for (let i = 0; i < Math.max(tabs, 1); i++) {
    await app.evaluate(`document.querySelectorAll('[role=dialog] [role=tab]')[${i}]?.click()`);
    await sleep(500);
    const found = await controls(app.cdp);
    total += found.count;
    if (found.nameless.length) bad.push(`tab ${i}: ${found.nameless.join()}`);
  }
  check('every settings tab: every control named', bad.length === 0 && total > 0, `${tabs} tabs, ${bad.join('; ') || 'none unnamed'}`);
  check('the settings dialog keeps the keyboard inside', (await tabStops(app.cdp, 40)) > 2 && (await app.evaluate(`!!document.activeElement?.closest('[role=dialog]')`)));
  check('closes normally', (await app.quit()) === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  purgeKeys(data);
  console.log(`CYCLE5_DOCKS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
