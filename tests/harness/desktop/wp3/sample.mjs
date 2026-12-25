import { spawnSync } from 'node:child_process';

// Resource sample of a process and its children, shared by the WP3 tests.
/** One sample of the app's process tree: CPU seconds, private bytes, handles, threads, dedicated GPU memory and GPU engine use (sum over engines). */
export const sample = (pid) => {
  const script = `
    $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate
    $ids = @(${pid}); for ($i = 0; $i -lt $ids.Count; $i++) { $p = $all | Where-Object ProcessId -eq $ids[$i]; $ids += @($all | Where-Object { $_.ParentProcessId -eq $p.ProcessId -and $_.CreationDate -ge $p.CreationDate } | ForEach-Object ProcessId) }
    $gpu = @{}; (Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage' -ErrorAction SilentlyContinue).CounterSamples | ForEach-Object { if ($_.InstanceName -match 'pid_(\\d+)_') { $gpu[[int]$Matches[1]] += $_.CookedValue } }
    $use = @{}; (Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples | ForEach-Object { if ($_.InstanceName -match 'pid_(\\d+)_') { $use[[int]$Matches[1]] += $_.CookedValue } }
    Get-Process -Id $ids -ErrorAction SilentlyContinue | ForEach-Object { '{0};{1};{2};{3};{4};{5};{6};{7}' -f $_.Id, $_.ProcessName, $_.TotalProcessorTime.TotalSeconds, $_.PrivateMemorySize64, $_.HandleCount, $_.Threads.Count, [long]$gpu[[int]$_.Id], [double]$use[[int]$_.Id] }`;
  const r = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' });
  const groups = {};
  for (const line of r.stdout.split(/\r?\n/).filter(Boolean)) {
    const [id, name, cpu, priv, handles, threads, gpu, use] = line.split(';');
    const key = Number(id) === pid ? 'host' : /obs-browser-page/i.test(name) ? 'browser' : /msedgewebview2/i.test(name) ? 'webview' : 'other';
    const g = (groups[key] ??= { procs: 0, cpu: 0, privateMb: 0, handles: 0, threads: 0, gpuMb: 0, gpuUtil: 0 });
    g.procs++;
    g.cpu += Number(cpu.replace(',', '.'));
    g.privateMb += Number(priv) / 1048576;
    g.handles += Number(handles);
    g.threads += Number(threads);
    g.gpuMb += Number(gpu) / 1048576;
    g.gpuUtil += Number(use.replace(',', '.'));
  }
  return groups;
};
