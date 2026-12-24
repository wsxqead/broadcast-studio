// What the program connects to when it starts and idles: TCP connections of its own process tree that
// leave this PC, the browser component's request log, and the files the OBS update checks would write. Usage: node network.mjs <new workdir>
// Env: BS_PREVIEW
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { launch, sleep, purgeKeys } from '../wp1/app.mjs';

const work = process.argv[2].replaceAll('\\', '/');
const data = `${work}/data`;
const ps = (script) => spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).stdout.trim();
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
// Watcher first: it polls while the program starts, so short connections are not missed as easily.
const watch = (pid) => ps(`
  $seen = @{}
  $end = (Get-Date).AddSeconds(15)
  while ((Get-Date) -lt $end) {
    $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate
    $ids = @(${pid}); for ($i = 0; $i -lt $ids.Count; $i++) { $p = $all | Where-Object ProcessId -eq $ids[$i]; $ids += @($all | Where-Object { $_.ParentProcessId -eq $p.ProcessId -and $_.CreationDate -ge $p.CreationDate } | ForEach-Object ProcessId) }
    Get-NetTCPConnection -ErrorAction SilentlyContinue | Where-Object { $ids -contains $_.OwningProcess -and $_.RemoteAddress -notin '127.0.0.1','::1','0.0.0.0','::' } |
      ForEach-Object { $n = ($all | Where-Object ProcessId -eq $_.OwningProcess).Name; $seen["$n $($_.RemoteAddress):$($_.RemotePort)"] = 1 }
  }
  $seen.Keys`);
let app;
try {
  // The component's own network log lists every request it starts, however short.
  const netlog = `${work}/netlog.json`;
  app = await launch(data, { args: [`--log-net-log=${netlog}`] });
  const remote = watch(app.pid).split(/\r?\n/).filter(Boolean);
  const own = remote.filter((l) => !/^msedgewebview2/i.test(l));
  check('the program itself opens no connection to another computer', own.length === 0, own.join(', ') || 'none');
  console.log(`NOTE WebView2 runtime processes: ${remote.filter((l) => /^msedgewebview2/i.test(l)).join(', ') || 'no connection seen'}`);
  // A downloaded package leaves the server's ETag behind.
  for (const plugin of ['rtmp-services', 'win-capture']) {
    const meta = `${data}/module-config/${plugin}/meta.json`;
    check(`${plugin} downloads nothing`, !existsSync(meta) || !readFileSync(meta, 'utf8').includes('etag'));
  }
  const log = readFileSync(`${data}/logs/desktop.log`, 'utf8');
  check('both plugins are still loaded', /rtmp-services/.test(log) && /win-capture/.test(log));
  await app.quit();
  await sleep(1000);
  const urls = [...readFileSync(netlog, 'utf8').matchAll(/"url":"(https?:\/\/[^"?#]*)/g)].map((m) => m[1]);
  const away = [...new Set(urls.filter((u) => !/^http:\/\/(127\.0\.0\.1|localhost|absolute)[:/]/.test(u)))];
  check('the browser component starts no request to another computer', urls.length > 0 && away.length === 0, away.join(', ') || `${urls.length} local request(s)`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  if (app && app.exit === null) app.proc.kill();
  await sleep(500);
  purgeKeys(data);
  console.log(`NETWORK passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
