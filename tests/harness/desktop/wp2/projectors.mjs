// Projectors, the multiview and the added shortcut actions.
// Usage: node projectors.mjs <new workdir>  Env: BS_PREVIEW
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const shots = `${work}/shots`;
mkdirSync(shots, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};

// Runs a script against the projector windows of one process (window messages and PrintWindow only:
// nothing else on the screen is read).
const native = (pid, body) =>
  spawnSync('powershell', ['-NoProfile', '-Command', `
Add-Type -AssemblyName System.Drawing
Add-Type -Name U -Namespace W -MemberDefinition @'
public delegate bool EnumProc(System.IntPtr h, System.IntPtr l);
[DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, System.IntPtr l);
[DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(System.IntPtr h, System.Text.StringBuilder s, int n);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr h, out uint p);
[DllImport("user32.dll")] public static extern bool PostMessage(System.IntPtr h, uint m, System.IntPtr w, System.IntPtr l);
[DllImport("user32.dll")] public static extern bool GetClientRect(System.IntPtr h, out RECT r);
[DllImport("user32.dll")] public static extern bool PrintWindow(System.IntPtr h, System.IntPtr dc, uint f);
[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);
public struct RECT { public int L, T, R, B; }
'@
$found = New-Object System.Collections.ArrayList
[void][W.U]::EnumWindows({ param($h, $l)
  $p = 0; [void][W.U]::GetWindowThreadProcessId($h, [ref]$p)
  if ($p -eq ${pid}) { $s = New-Object System.Text.StringBuilder 64; [void][W.U]::GetClassName($h, $s, 64); if ($s.ToString() -eq 'BroadcastStudioProjector') { [void]$found.Add($h) } }
  $true }, [System.IntPtr]::Zero)
${body}
`], { encoding: 'utf8', timeout: 30000 }).stdout.trim();
const press = (vk) => spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -Name K -Namespace W -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);'; [W.K]::keybd_event(${vk},0,0,[System.UIntPtr]::Zero); Start-Sleep -Milliseconds 60; [W.K]::keybd_event(${vk},0,2,[System.UIntPtr]::Zero)`], { timeout: 20000 });

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  const scenes = async () => app.req('scene.list');
  const first = await scenes();
  await sleep(1500);
  const open = (params) => app.req('projector.open', params);
  const list = await app.req('projector.list');
  check('monitors are listed', list.monitors.length >= 1 && list.open === 0, JSON.stringify(list.monitors.length));
  await open({ type: 'multiview' });
  await open({ type: 'program' });
  await open({ type: 'preview' });
  const source = (await app.req('source.listAll')).sources.find((s) => !s.isScene);
  const four = await open({ type: 'source', id: source.id });
  check('four projectors open', four.open === 4, `${four.open}`);
  check('an unknown source is refused', !(await app.raw('projector.open', { type: 'source', id: 'no-such' })).ok);
  await sleep(2500);
  const rects = native(app.pid, `
$i = 0
foreach ($h in $found) { $r = New-Object W.U+RECT; [void][W.U]::GetClientRect($h, [ref]$r)
  $b = New-Object System.Drawing.Bitmap ($r.R), ($r.B); $g = [System.Drawing.Graphics]::FromImage($b); $dc = $g.GetHdc()
  [void][W.U]::PrintWindow($h, $dc, 3); $g.ReleaseHdc($dc); $b.Save("${shots}/w$i.png"); $i++ }
$i`);
  check('each projector has its own window', rects.endsWith('4'), rects);

  // multiview: the second scene cell (bottom half, second column)
  const second = first.scenes.filter((s) => !s.portrait)[1];
  native(app.pid, `
foreach ($h in $found) { $r = New-Object W.U+RECT; [void][W.U]::GetClientRect($h, [ref]$r)
  $x = [int]($r.R * 3 / 8); $y = [int]($r.B * 5 / 8)
  [void][W.U]::PostMessage($h, 0x0201, [System.IntPtr]1, [System.IntPtr]($y * 65536 + $x)) }`);
  await sleep(1500);
  check('a click in the multiview selects that scene', (await scenes()).currentSceneId === second.id, `${(await scenes()).currentSceneId} want ${second.id}`);
  native(app.pid, `if ($found.Count) { [void][W.U]::PostMessage($found[0], 0x0100, [System.IntPtr]0x1B, [System.IntPtr]0) }`);
  await sleep(800);
  check('Esc closes one', (await app.req('projector.list')).open === 3);
  check('close all', (await app.req('projector.close')).open === 0);

  // shortcuts: F14 source on/off, F15 filter on/off, F16 program screenshot
  const sceneId = (await scenes()).currentSceneId;
  await app.req('scene.select', { sceneId: first.scenes[0].id });
  await sleep(800);
  const items = async () => (await app.req('source.list', {})).items;
  const item = (await items())[0];
  await app.req('filter.add', { sourceId: item.sourceId, type: 'color_filter_v2', name: 'tint' }).catch(() => undefined);
  const key = (action, arg, code) => ({ action, arg, code, ctrl: false, alt: false, shift: false, global: true });
  await app.req('hotkey.set', { bindings: [key('source.toggle', item.sourceId, 'F14'), key('filter.toggle', `${item.sourceId}\ntint`, 'F15'), { ...key('screenshot.program', undefined, 'F16') }] });
  await sleep(1000);
  press(0x7d);
  await sleep(1200);
  check('a shortcut hides the source', (await items()).find((i) => i.itemId === item.itemId).visible === false);
  press(0x7d);
  await sleep(1200);
  check('and shows it again', (await items()).find((i) => i.itemId === item.itemId).visible === true);
  press(0x7e);
  await sleep(1200);
  const filters = (await app.req('filter.list', { sourceId: item.sourceId })).filters;
  check('a shortcut turns the filter off', filters.find((f) => f.name === 'tint')?.enabled === false, JSON.stringify(filters.map((f) => [f.name, f.enabled])));
  const folder = (await app.req('recording.check', {})).folder ?? (await app.req('recording.check', {})).defaultFolder;
  const pictures = () => (existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.png')).length : 0);
  const before = pictures();
  press(0x7f);
  await sleep(2000);
  check('a shortcut saves a screenshot', pictures() === before + 1, `${before} -> ${pictures()}`);
  await app.req('hotkey.set', { bindings: [] });

  await open({ type: 'multiview' });
  await open({ type: 'program', monitor: -1 });
  await sleep(1000);
  await app.quit();
  check('quits normally with projectors open', app.exit === 0, `${app.exit}`);
  check('no error in the log', !/\berror\b.*projector/i.test(readFileSync(`${data}/logs/desktop.log`, 'utf8')));
  writeFileSync(`${work}/scene.txt`, `${sceneId}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`PROJECTORS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
