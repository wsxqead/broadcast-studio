// WP1 multi-monitor checks on the real monitors. Needs a second monitor to the right of the primary one.
// Usage: node monitors.mjs <workdir> [second monitor x, default 2560]
import { readFileSync, writeFileSync } from 'node:fs';
import { launch, win, sleep, purgeKeys } from './app.mjs';

const work = process.argv[2];
const X2 = Number(process.argv[3] ?? 2560);
const data = `${work}/data`;
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const windows = (app) => win(app.pid, 'list');
const mainWin = (app) => windows(app).find((w) => w.class === 'BroadcastStudioMainWindow');
const panelWin = (app) => windows(app).find((w) => w.class === 'BroadcastStudioPanelWindow');
const preview = (w) => w.children.find((c) => c.class.includes('Preview'));
const inside = (c, p) => c && c.rect[0] >= p.rect[0] && c.rect[0] + c.rect[2] <= p.rect[0] + p.rect[2] && c.rect[1] >= p.rect[1] && c.rect[1] + c.rect[3] <= p.rect[1] + p.rect[3];
const near = (a, b, tol = 2) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const shot = (app, w, name) => win(app.pid, 'shot', w.hwnd, `${work}/${name}.png`);
let app;
try {
  // 1: move between monitors, detach a panel, move it, small window, popups
  app = await launch(data);
  await sleep(2500);
  let m = mainWin(app);
  win(app.pid, 'move', m.hwnd, X2 + 200, 120, 1600, 1000);
  await sleep(1500);
  m = mainWin(app);
  check('main window on monitor 2', m.rect[0] >= X2, JSON.stringify(m.rect));
  check('preview follows the window', inside(preview(m), m), JSON.stringify(preview(m)?.rect));
  shot(app, m, 'main-monitor2');

  check('panel menu opens', await app.click('[data-testid="group-mixer"] header .ui-menu__trigger'));
  await sleep(600);
  check('detach menu item', await app.click('[role="menuitem"]', '별도 창'));
  await sleep(3000);
  let p = panelWin(app);
  check('panel window opened', !!p, p && JSON.stringify(p.rect));
  if (p) {
    for (const [label, x] of [['monitor 1', 300], ['monitor 2', X2 + 900]]) {
      win(app.pid, 'move', p.hwnd, x, 300, 640, 420);
      await sleep(1200);
      p = panelWin(app);
      check(`panel window moved to ${label}`, near(p.rect, [x, 300, 640, 420]), JSON.stringify(p.rect));
    }
    shot(app, p, 'panel-monitor2');
  }
  const panelRect = p?.rect;

  win(app.pid, 'move', mainWin(app).hwnd, X2 + 100, 100, 700, 400);
  await sleep(1500);
  m = mainWin(app);
  check('minimum window size is enforced', m.rect[2] >= 1024 && m.rect[3] >= 640, JSON.stringify(m.rect));
  check('preview inside the small window', !preview(m) || inside(preview(m), m), JSON.stringify(preview(m)?.rect));
  shot(app, m, 'main-small');
  const overflow = await app.evaluate(`(() => { const bad = [...document.querySelectorAll('button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.bottom > innerHeight + 1); }); return bad.map((b) => b.textContent || b.getAttribute('aria-label')); })()`);
  check('no button is pushed outside the small window', overflow.length === 0, JSON.stringify(overflow));

  check('file menu opens', await app.click('button', '파일'));
  await sleep(900);
  shot(app, mainWin(app), 'menu-over-preview');
  await app.evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.body.click(); true`);
  await sleep(500);

  // 2: placement is saved and restored
  win(app.pid, 'move', mainWin(app).hwnd, X2 + 240, 160, 1500, 950);
  await sleep(1200);
  const saved = mainWin(app).rect;
  check('clean exit 1', (await app.quit()) === 0);
  app = await launch(data);
  await sleep(3500);
  m = mainWin(app);
  check('main window position and size restored on monitor 2', near(m.rect, saved), `${JSON.stringify(saved)} -> ${JSON.stringify(m.rect)}`);
  p = panelWin(app);
  check('detached panel restored', !!p && !!panelRect && near(p.rect, panelRect), `${JSON.stringify(panelRect)} -> ${JSON.stringify(p?.rect)}`);

  // 3: maximized on monitor 2
  win(app.pid, 'max', m.hwnd);
  await sleep(1200);
  shot(app, mainWin(app), 'main-maximized');
  check('clean exit 2', (await app.quit()) === 0);
  app = await launch(data);
  await sleep(3000);
  m = mainWin(app);
  check('maximized state restored on monitor 2', m.max && m.rect[0] >= X2 - 20, JSON.stringify(m.rect));
  check('clean exit 3', (await app.quit()) === 0);

  // 4: a saved position on no monitor is recovered
  const file = `${data}/settings/app.json`;
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  doc.mainWindow = { x: -20000, y: -20000, width: 1400, height: 900, maximized: false };
  writeFileSync(file, JSON.stringify(doc));
  app = await launch(data);
  await sleep(3000);
  m = mainWin(app);
  check('off-screen position recovered', m.rect[0] > -200 && m.rect[1] > -50, JSON.stringify(m.rect));
  check('clean exit 4', (await app.quit()) === 0);
} catch (e) {
  fail++;
  console.log(`FAIL exception — ${e.stack}`);
  app?.proc.kill();
} finally {
  purgeKeys(data);
  console.log(`MONITORS passed=${pass}/${pass + fail}`);
}
