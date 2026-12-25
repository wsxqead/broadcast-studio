// WP2 E: tray, log view, safe mode. Usage: node environment.mjs <new workdir>  Env: BS_PREVIEW, BS_EXE
import { mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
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
// The main window of one process: "visible iconic"; with "min" or "close" it is minimized first.
const WINDOW = `
import ctypes, sys
from ctypes import wintypes
u = ctypes.windll.user32
pid, act = int(sys.argv[1]), sys.argv[2]
found = []
@ctypes.WINFUNCTYPE(ctypes.c_bool, wintypes.HWND, wintypes.LPARAM)
def each(h, _):
    p = wintypes.DWORD(); u.GetWindowThreadProcessId(h, ctypes.byref(p))
    name = ctypes.create_unicode_buffer(64); u.GetClassNameW(h, name, 64)
    if p.value == pid and name.value == 'BroadcastStudioMainWindow': found.append(h)
    return True
u.EnumWindows(each, 0)
h = found[0]
if act == 'min': u.ShowWindow(h, 6)
if act == 'show': u.ShowWindow(h, 9)
import time; time.sleep(0.5)
print(int(bool(u.IsWindowVisible(h))), int(bool(u.IsIconic(h))))
`;
const win = (app, act = 'look') => spawnSync('python', ['-I', '-c', WINDOW, String(app.proc.pid), act], { encoding: 'utf8' }).stdout.trim();

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await sleep(1500);
  const log = await app.req('diag.readLog', { which: 'current' });
  check('this run can be read', log.found && log.text.includes('starting'), String(log.text.length));
  check('not in safe mode by default', !(await app.req('app.getInfo')).safeMode);

  await app.req('settings.set', { trayEnabled: true, trayMinimize: true });
  await sleep(2500);
  check('the tray icon is added', (await app.req('diag.readLog', { which: 'current' })).text.includes('tray: on'));
  check('minimizing hides the window', win(app, 'min') === '0 1', win(app));
  check('it can be brought back', win(app, 'show') === '1 0', win(app));
  win(app, 'min');
  await app.req('settings.set', { trayEnabled: false });
  await sleep(2500);
  check('turning the tray off shows the hidden window', win(app) === '1 0', win(app));

  await app.req('settings.set', { trayEnabled: true, trayStart: true, safeModeNext: true });
  await app.quit();
  app = await launch(data, { args: ['--dev-template'] });
  await sleep(3000);
  check('it starts hidden in the tray', win(app) === '0 1', win(app));
  check('the next start is in safe mode', (await app.req('app.getInfo')).safeMode === true);
  for (const cmd of ['script.list', 'plugin.list', 'websocket.get']) {
    const r = await app.raw(cmd, {});
    check(`${cmd} is refused in safe mode`, !r.ok && r.error.message.startsWith('safe_mode|'), JSON.stringify(r.error));
  }
  check('the previous run can be read', (await app.req('diag.readLog', { which: 'previous' })).text.includes('tray: on'));
  await app.quit();
  app = await launch(data, { args: ['--dev-template'] });
  await sleep(2000);
  check('safe mode was for one start only', !(await app.req('app.getInfo')).safeMode && (await app.raw('script.list', {})).ok);
} catch (e) {
  check('no exception', false, String(e?.stack ?? e));
} finally {
  if (app) await app.quit().catch(() => undefined);
  purgeKeys(data);
  console.log(`ENVIRONMENT passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
