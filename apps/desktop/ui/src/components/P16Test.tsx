import { useEffect } from 'react';
import { useApp } from '../app/context';
import { BridgeError } from '../protocol/bridge';
import type { OutputsData, RecordingFiles } from '../protocol/types';

/**
 * Diagnostics only (dev server, ?p16Test=1): Phase 16 recording file management
 * through the real host. The runner seeds the recording folder with
 * seed-a.mp4, seed-b.mkv and readme.txt first (tests/harness/desktop/run-p16-test.sh).
 * Starts one short real recording to the local folder (no server, no stream key).
 * It never calls recording.open / recording.reveal / recording.openFolder with a
 * valid target: those start the user's player or Explorer (checked by hand).
 */
let started = false;

export function P16Test({ mode }: { mode: number }) {
  const { bridge, openRecordings } = useApp();
  useEffect(() => {
    if (started) return;
    started = true;
    let pass = 0;
    let total = 0;
    const say = (text: string) => bridge.request('diag.log', { text: text.slice(0, 1900) }).catch(() => undefined);
    const add = (name: string, ok: boolean, detail = '') => {
      total += 1;
      if (ok) pass += 1;
      void say(`P16TEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail.slice(0, 200)}` : ''}`);
    };
    const req = <T,>(cmd: Parameters<typeof bridge.request>[0], params: Record<string, unknown> = {}) => bridge.request<T>(cmd, params, 30000);
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const refused = async (name: string, cmd: Parameters<typeof bridge.request>[0], params: Record<string, unknown>, reason: string) => {
      try {
        await req(cmd, params);
        add(name, false, 'accepted');
      } catch (e) {
        const m = e instanceof BridgeError ? e.message : String(e);
        add(name, m.startsWith(`${reason}|`) || m.includes(reason), m);
      }
    };
    const rows = () => Array.from(document.querySelectorAll('[data-testid="rec-file"]'));
    const waitRows = async (n: number) => {
      for (let i = 0; i < 40; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- polling the DOM on purpose
        await sleep(250);
        if (rows().length >= n) return true;
      }
      return false;
    };

    (async () => {
      const before = await req<RecordingFiles>('recording.list');
      const names = before.items.map((i) => i.name);
      add('list: folder exists', before.exists, before.folder);
      add('list: seed videos only (txt excluded)', names.includes('seed-a.mp4') && names.includes('seed-b.mkv') && !names.some((n) => n.endsWith('.txt')), names.join(','));
      add('list: newest first', before.items.every((x, i, a) => i === 0 || a[i - 1].modifiedMs >= x.modifiedMs));
      add('list: nothing active, sizes read', before.items.every((x) => !x.active && x.size >= 0));

      await refused('open: traversal refused', 'recording.open', { name: '..\\seed-a.mp4' }, 'invalid');
      // REC-12 allows up to two sub-folders: still nothing that leaves the recording folder.
      await refused('open: parent folder refused', 'recording.open', { name: 'sub/../../seed-a.mp4' }, 'invalid');
      await refused('open: rooted path refused', 'recording.open', { name: '/seed-a.mp4' }, 'invalid');
      await refused('open: too deep refused', 'recording.open', { name: 'a/b/c/seed-a.mp4' }, 'invalid');
      await refused('open: missing file in a sub-folder', 'recording.open', { name: 'sub/seed-a.mp4' }, 'rec_file_missing');
      await refused('open: drive path refused', 'recording.reveal', { name: 'C:\\Windows\\x.mp4' }, 'invalid');
      await refused('open: non-video refused', 'recording.open', { name: 'readme.txt' }, 'invalid');
      await refused('open: empty refused', 'recording.reveal', { name: '' }, 'empty');
      await refused('open: moved/deleted file', 'recording.open', { name: 'no-such-file.mp4' }, 'rec_file_missing');
      await refused('reveal: moved/deleted file', 'recording.reveal', { name: 'no-such-file.mkv' }, 'rec_file_missing');

      // Dialog with the seeded files (mode 2 keeps it open for a screenshot).
      openRecordings();
      add('dialog: rows shown', await waitRows(2), `rows=${rows().length}`);
      if (mode === 2) {
        await sleep(600);
        await say('P16SHOT dialog-idle');
        await sleep(2500); // shot.py captures after the line is seen
      }
      (document.querySelector('[data-testid="rec-files-close"]') as HTMLButtonElement | null)?.click();

      // A real short recording: active file marked, cannot be opened, completed file listed with a size.
      try {
        const start = await req<{ path: string }>('recording.start');
        const name = start.path.split(/[\\/]/).pop() ?? '';
        await sleep(2500);
        const during = await req<RecordingFiles>('recording.list');
        const act = during.items.filter((i) => i.active);
        add('recording: exactly one active file, its name', act.length === 1 && act[0].name === name, `${name} / ${act.map((a) => a.name).join(',')}`);
        await refused('recording: active file cannot be opened', 'recording.open', { name }, 'rec_file_active');
        openRecordings();
        await sleep(800);
        const openBtn = document.querySelector('[data-testid="rec-file"] [data-testid="rec-file-open"]');
        const writing = Array.from(document.querySelectorAll('[data-testid="rec-file"]')).find((r) => r.textContent?.includes(name));
        add('dialog: active row marked, open disabled', !!writing && !!openBtn && !!writing.querySelector<HTMLButtonElement>('[data-testid="rec-file-open"]')?.disabled, writing?.textContent?.slice(0, 80) ?? 'no row');
        if (mode === 2) {
          await say('P16SHOT dialog-recording');
          await sleep(2500);
        }
        (document.querySelector('[data-testid="rec-files-close"]') as HTMLButtonElement | null)?.click();
        await req('recording.stop');
        for (let i = 0; i < 60; i += 1) {
          // eslint-disable-next-line no-await-in-loop
          await sleep(250);
          // eslint-disable-next-line no-await-in-loop
          const o = (await req<OutputsData>('output.list')).recording;
          if (!o || o.state === 'Idle') break;
        }
        const after = await req<RecordingFiles>('recording.list');
        const done = after.items.find((i) => i.name === name);
        add('recording: finished file listed, not active, size > 0', !!done && !done.active && done.size > 0, done ? `${done.size} B` : 'missing');
        add('recording: nothing active afterwards', after.items.every((i) => !i.active));
      } catch (e) {
        add('recording: real recording', false, e instanceof BridgeError ? e.message : String(e));
      }
    })()
      .catch((e) => add('exception', false, String(e)))
      .finally(() => {
        void say(`P16TEST RESULT mode=${mode} passed=${pass}/${total}`).then(() => {
          if (new URLSearchParams(window.location.search).get('autoQuit') === '1') void bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
        });
      });
  }, [bridge, mode, openRecordings]);
  return null;
}
