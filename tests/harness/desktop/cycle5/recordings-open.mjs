// REC-13: the recording list, its name rules, and really opening a file, showing it and opening its folder.
// The recording is silent (every audio channel muted). Opening starts this PC's player for the file (or the Windows
// app chooser), so that part runs only when neither is already running, and only those processes are ended.
// Usage: node recordings-open.mjs <new workdir>  Env: BS_PREVIEW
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
const ps = (script) => spawnSync('pwsh', ['-NoProfile', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`], { encoding: 'utf8' }).stdout.trim();
/** Player or "open with" chooser processes (Windows decides which of the two an opened file brings up). */
const handlers = (player) => ps(`Get-Process | Where-Object { $_.ProcessName -eq 'OpenWith'${player ? ` -or $_.ProcessName -like '${player.slice(0, 3)}*'` : ''} } | ForEach-Object { "$($_.Id)|$($_.ProcessName)" }`).split(/\r?\n/).filter(Boolean);
const explorer = (mark, close) =>
  ps(`$w = (New-Object -ComObject Shell.Application).Windows() | Where-Object { $_.LocationURL -like '*${mark}*' }; $w | ForEach-Object { "$($_.LocationURL)|$($_.Document.FocusedItem.Name)"; ${close ? '$_.Quit()' : ''} }`);
const until = async (f, tries = 20) => {
  for (let i = 0; i < tries; i++) {
    const v = f();
    if (v) return v;
    await sleep(700);
  }
  return null;
};

let app;
try {
  app = await launch(data, { args: ['--dev-template'] });
  for (const c of (await app.req('audio.list')).channels) await app.req('audio.setMuted', { id: c.id, muted: true });
  const state = async () => (await app.req('engine.getState')).recordingState;
  const record = async () => {
    await app.req('recording.start');
    await sleep(3500);
    await app.req('recording.stop');
    for (let i = 0; i < 60 && (await state()) !== 'Idle'; i++) await sleep(200);
  };
  await record();
  await sleep(1100);
  await app.req('recording.start');
  await sleep(1500);
  const during = await app.req('recording.list');
  const active = during.items.find((i) => i.active);
  check('the list marks the file being written', during.items.length === 2 && !!active, `${during.items.length}`);
  check('opening the file being written is refused', (await app.raw('recording.open', { name: active?.name ?? '' })).error?.message.startsWith('rec_file_active') === true);
  await app.req('recording.stop');
  for (let i = 0; i < 60 && (await state()) !== 'Idle'; i++) await sleep(200);
  const list = (await app.req('recording.list')).items;
  check('newest first, with size and time', list.length === 2 && list[0].modifiedMs >= list[1].modifiedMs && list.every((i) => i.size > 1000 && !i.active), JSON.stringify(list.map((i) => i.size)));

  for (const name of ['..\\settings\\app.json', '../x.mkv', 'C:\\Windows\\win.ini', 'a.exe', '\\\\127.0.0.1\\share\\a.mkv']) {
    const r = await app.raw('recording.open', { name });
    check(`a name outside the rules is refused: ${name}`, !r.ok && r.error.code === 'invalid_params', r.error?.message);
  }
  check('a file that is gone is reported', (await app.raw('recording.open', { name: 'gone.mkv' })).error?.message.startsWith('rec_file_missing') === true);

  // ---- open: the file is handed to Windows, which starts the chosen player or asks which one to use
  const player = ps(`(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.mkv\\UserChoice' -ErrorAction SilentlyContinue).ProgId`).split('.')[0];
  const before = handlers(player);
  if (before.length) {
    console.log(`SKIP open: ${before.join()} already running`);
  } else {
    await app.req('recording.open', { name: list[0].name });
    const found = await until(() => (handlers(player).length ? handlers(player) : null));
    check('Windows takes the file (player or app chooser)', !!found, `${found ?? ''}`);
    await sleep(2500);
    for (const p of handlers(player)) ps(`Stop-Process -Id ${p.split('|')[0]} -ErrorAction SilentlyContinue`); // started by this test
  }

  // ---- Explorer: the folder, and the file selected in it
  const mark = work.split('/').at(-1);
  await app.req('recording.reveal', { name: list[1].name });
  const shown = await until(() => (explorer(mark, false).includes(list[1].name.split('.')[0]) ? explorer(mark, false) : null), 12);
  check('show in folder selects that file', !!shown, shown ? '' : explorer(mark, false).replace(/.*test-media/, '…'));
  explorer(mark, true);
  await sleep(1000);
  await app.req('recording.openFolder');
  const opened = await until(() => explorer(mark, false) || null, 12);
  check('open folder shows the recording folder', !!opened && opened.includes('recordings'));
  explorer(mark, true);
  check('closes normally', (await app.quit()) === 0, `${app.exit}`);
} catch (e) {
  check('run completed', false, e.stack ?? String(e));
} finally {
  await app?.quit().catch(() => undefined);
  purgeKeys(data);
  console.log(`CYCLE5_RECORDINGS passed=${pass}/${pass + fail}`);
  process.exit(fail ? 1 : 0);
}
