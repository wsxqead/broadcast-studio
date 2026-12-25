import { spawnSync } from 'node:child_process';

// Resource sample of a process and its children, shared by the WP3 tests.
/** One sample of the app's process tree: CPU seconds, private bytes, handles, threads, dedicated GPU memory and GPU engine use (sum over engines). */
export const sample = (pid) => {
  const script = `
    $all = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate
    $ids = @(${pid}); for ($i = 0; $i -lt $ids.Count; $i++) { $p = $all | Where-Object ProcessId -eq $ids[$i]; $ids += @($all | Where-Object { $_.ParentProcessId -eq $p.ProcessId -and $_.CreationDate -ge $p.CreationDate } | ForEach-Object ProcessId) }
    # "Local Usage" is what the process really holds in video memory. "Dedicated Usage" keeps counting shared textures
    # that were opened, copied from and released (WP3, docs/45 1.19), so it is recorded only for comparison.
    $gpu = @{}; (Get-Counter '\\GPU Process Memory(*)\\Local Usage' -ErrorAction SilentlyContinue).CounterSamples | ForEach-Object { if ($_.InstanceName -match 'pid_(\\d+)_') { $gpu[[int]$Matches[1]] += $_.CookedValue } }
    $ded = @{}; (Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage' -ErrorAction SilentlyContinue).CounterSamples | ForEach-Object { if ($_.InstanceName -match 'pid_(\\d+)_') { $ded[[int]$Matches[1]] += $_.CookedValue } }
    $adapter = ((Get-Counter '\\GPU Adapter Memory(*)\\Dedicated Usage' -ErrorAction SilentlyContinue).CounterSamples | Measure-Object CookedValue -Sum).Sum
    $use = @{}; $byType = @{}; (Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples | ForEach-Object {
      if ($_.InstanceName -match 'pid_(\\d+)_.*engtype_(.+)$') { $id = [int]$Matches[1]; $type = $Matches[2].ToLower() -replace '[^a-z0-9]', ''
        $use[$id] += $_.CookedValue; $byType["$id/$type"] += $_.CookedValue; $byType["all/$type"] += $_.CookedValue } }
    'all;{0};{1};{2};{3};{4}' -f [double]$byType['all/3d'], [double]$byType['all/videoencode'], [double]$byType['all/copy'], [double]$byType['all/cuda'], [long]$adapter
    Get-Process -Id $ids -ErrorAction SilentlyContinue | ForEach-Object { '{0};{1};{2};{3};{4};{5};{6};{7};{8};{9};{10};{11};{12}' -f $_.Id, $_.ProcessName, $_.TotalProcessorTime.TotalSeconds, $_.PrivateMemorySize64, $_.HandleCount, $_.Threads.Count, [long]$gpu[[int]$_.Id], [double]$use[[int]$_.Id], [double]$byType["$($_.Id)/3d"], [double]$byType["$($_.Id)/videoencode"], [double]$byType["$($_.Id)/copy"], [double]$byType["$($_.Id)/cuda"], [long]$ded[[int]$_.Id] }`;
  const r = spawnSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8', timeout: 60000 });
  const groups = {};
  const num = (v) => Number((v ?? '0').replace(',', '.'));
  // Whole-GPU load per engine (all processes), not part of the groups so that callers do not sum it twice.
  let all = {};
  for (const line of (r.stdout ?? '').split(/\r?\n/).filter(Boolean)) {
    const [id, name, cpu, priv, handles, threads, gpu, use, d3, enc, copy, cuda, ded] = line.split(';');
    if (id === 'all') {
      all = { gpu3d: num(name), gpuEnc: num(cpu), gpuCopy: num(priv), gpuCuda: num(handles), gpuMb: num(threads) / 1048576 };
      continue;
    }
    const key = Number(id) === pid ? 'host' : /obs-browser-page/i.test(name) ? 'browser' : /msedgewebview2/i.test(name) ? 'webview' : 'other';
    const g = (groups[key] ??= { procs: 0, cpu: 0, privateMb: 0, handles: 0, threads: 0, gpuMb: 0, gpuUtil: 0, gpu3d: 0, gpuEnc: 0, gpuCopy: 0, gpuCuda: 0, gpuDedMb: 0 });
    g.procs++;
    g.cpu += Number(cpu.replace(',', '.'));
    g.privateMb += Number(priv) / 1048576;
    g.handles += Number(handles);
    g.threads += Number(threads);
    g.gpuMb += Number(gpu) / 1048576;
    g.gpuUtil += num(use);
    g.gpu3d += num(d3);
    g.gpuEnc += num(enc);
    g.gpuCopy += num(copy);
    g.gpuCuda += num(cuda);
    g.gpuDedMb += num(ded) / 1048576;
  }
  return Object.defineProperty(groups, 'allGpu', { value: all });
};
