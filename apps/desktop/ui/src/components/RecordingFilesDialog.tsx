import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { formatBytes } from '../app/format';
import { useLang, useT } from '../i18n';
import { BridgeError } from '../protocol/bridge';
import type { RecordingFiles } from '../protocol/types';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { ListRow } from './ui/ListRow';

/** "2026-12-21 14:03" in local time (the file's last-write time). */
export function formatWhen(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/**
 * Recent recordings (Phase 16). Read-only toward the files: it lists the
 * video files of the recording folder, opens one in the default player or
 * shows it in Explorer. It never deletes, moves or converts anything. The
 * file being written is marked and cannot be opened until the recording ends.
 */
export function RecordingFilesDialog({ onClose }: { onClose: () => void }) {
  const { bridge, state } = useApp();
  const t = useT();
  const lang = useLang();
  const [res, setRes] = useState<RecordingFiles | null>(null);
  const [error, setError] = useState('');
  const recState = state.recording?.state;

  const load = useCallback(async () => {
    try {
      setRes(await bridge.request<RecordingFiles>('recording.list'));
    } catch (e) {
      setError(describeError(lang, e));
    }
  }, [bridge, lang]);
  useEffect(() => {
    let alive = true;
    bridge
      .request<RecordingFiles>('recording.list')
      .then((r) => alive && setRes(r))
      .catch((e) => alive && setError(describeError(lang, e)));
    return () => {
      alive = false;
    };
  }, [bridge, lang, recState]); // again when a recording starts or ends
  const hasActive = !!res?.items.some((i) => i.active);
  useEffect(() => {
    if (!hasActive) return;
    const id = window.setInterval(() => void load(), 3000); // the size of the file being written grows
    return () => window.clearInterval(id);
  }, [hasActive, load]);

  const act = (cmd: 'recording.open' | 'recording.reveal' | 'recording.openFolder' | 'recording.remux', name?: string) => {
    setError('');
    bridge.request(cmd, name ? { name } : {}).catch((e: unknown) => {
      setError(e instanceof BridgeError && e.code === 'not_found' ? `${describeError(lang, e)} ${t('rec.files.refreshed')}` : describeError(lang, e));
      if (e instanceof BridgeError && e.code === 'not_found') void load(); // moved or deleted: the list catches up
    });
  };

  return (
    <Dialog
      title={t('rec.files.title')}
      className="ui-dialog--wide rec-files"
      actions={
        <>
          <span className="grow small output__error" role="alert" data-testid="rec-files-error">
            {error}
          </span>
          <Button icon="refresh" onClick={() => void load()} data-testid="rec-files-refresh">
            {t('rec.files.refresh')}
          </Button>
          <Button onClick={() => void bridge.request('recording.remuxPick').catch(() => undefined)} data-testid="rec-files-remux-pick">
            {t('rec.files.remuxPick')}
          </Button>
          <Button icon="folder" disabled={!res?.exists} onClick={() => act('recording.openFolder')} data-testid="rec-files-folder">
            {t('rec.files.openFolder')}
          </Button>
          <Button variant="primary" onClick={onClose} data-testid="rec-files-close">
            {t('common.close')}
          </Button>
        </>
      }
    >
      <p className="small muted rec-files__path" title={res?.folder} data-testid="rec-files-folder-path">
        {res ? res.folder : ''}
      </p>
      {res && !res.exists && <p className="small warning">{t('rec.files.folderMissing')}</p>}
      {res?.exists && res.items.length === 0 && <p className="small muted">{t('rec.files.empty')}</p>}
      <div className="rec-files__list" data-testid="rec-files-list">
        {res?.items.map((f) => (
          <ListRow
            key={f.name}
            tone={f.active ? 'live' : undefined}
            title={<span className="rec-files__name" title={f.name}>{f.name}</span>}
            sub={`${formatWhen(f.modifiedMs)} · ${formatBytes(f.size)}`}
            status={f.active ? <Badge tone="live">{t('rec.files.writing')}</Badge> : undefined}
            actions={
              <>
                <Button small disabled={f.active} title={f.active ? t('rec.files.activeHint') : undefined} onClick={() => act('recording.open', f.name)} data-testid="rec-file-open">
                  {t('rec.files.play')}
                </Button>
                {!f.name.toLowerCase().endsWith('.mp4') && (
                  <Button small disabled={f.active} onClick={() => act('recording.remux', f.name)} data-testid="rec-file-remux">
                    {t('rec.files.remux')}
                  </Button>
                )}
                <Button small onClick={() => act('recording.reveal', f.name)} data-testid="rec-file-reveal">
                  {t('rec.files.reveal')}
                </Button>
              </>
            }
            data-testid="rec-file"
          />
        ))}
      </div>
      {res?.more && <p className="small muted">{t('rec.files.more')}</p>}
      <p className="small muted">{t('rec.files.note')}</p>
    </Dialog>
  );
}
