// STA-09: the packaged installer on this PC, for the current user, silent: install, run, record, remove.
// Refuses to run when the program is already installed. Usage: node install-remove.mjs <new workdir> <setup.exe>
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';

const work = process.argv[2].replaceAll('\\', '/');
const setup = process.argv[3];
const chosen = `${work}/Onframe 설치 시험`;
const target = `${chosen}/Onframe`; // the installer makes its own folder inside the chosen one
mkdirSync(work, { recursive: true });
let pass = 0;
let fail = 0;
const check = (name, ok, detail = '') => {
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
};
const ps = (cmd) => spawnSync('pwsh', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' }).stdout.trim();
const state = () =>
  JSON.parse(ps(`@{ keys = @(Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' | Where-Object { $_.GetValue('DisplayName') -like 'Onframe*' }).Count; start = Test-Path "$([Environment]::GetFolderPath('Programs'))\\Onframe.lnk"; desktop = Test-Path "$([Environment]::GetFolderPath('Desktop'))\\Onframe.lnk" } | ConvertTo-Json -Compress`));
const run = (exe, args) => spawnSync('pwsh', ['-NoProfile', '-Command', `$p = Start-Process -FilePath '${exe}' -ArgumentList '${args}' -Wait -PassThru; $p.ExitCode`], { encoding: 'utf8', timeout: 600000 }).stdout.trim();

const before = state();
if (before.keys || before.start || before.desktop) {
  console.log(`SKIP the program is already installed here ${JSON.stringify(before)}`);
  process.exit(2);
}
let installed = false;
let app;
try {
  const code = run(setup, `/S /D=${chosen.replaceAll('/', '\\')}`);
  installed = existsSync(`${target}/uninstall.exe`);
  check('silent install finishes', code === '0' && installed, `exit ${code}`);
  const after = state();
  check('it is registered for this user, with shortcuts', after.keys === 1 && after.start, JSON.stringify(after));
  process.env.BS_PREVIEW = target;
  const { launch, sleep, purgeKeys } = await import('../wp1/app.mjs');
  const data = `${work}/data`;
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  await app.req('recording.start');
  await sleep(4000);
  await app.req('recording.stop');
  await sleep(3000);
  const files = existsSync(`${data}/recordings`) ? readdirSync(`${data}/recordings`) : [];
  check('the installed program runs and records', files.length === 1, files.join());
  check('and closes normally', (await app.quit()) === 0, `${app.exit}`);
  purgeKeys(data);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  if (installed) {
    // _?= keeps the uninstaller in place so it can be waited for; the empty folder is then removed here.
    const code = run(`${target}/uninstall.exe`.replaceAll('/', '\\'), `/S _?=${target.replaceAll('/', '\\')}`);
    const left = existsSync(target) ? readdirSync(target) : [];
    const gone = state();
    check('removal takes away the program, the registration and the shortcuts', code === '0' && gone.keys === 0 && !gone.start && !gone.desktop && left.filter((f) => f !== 'uninstall.exe').length === 0, `exit ${code} ${JSON.stringify(gone)} left ${left.join()}`);
  }
  console.log(`CYCLE5_INSTALL passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
