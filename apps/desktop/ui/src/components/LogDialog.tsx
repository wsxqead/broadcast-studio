import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

/** This program's own log (this run and the one before). Keys and passwords are never written to it. */
export function LogDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const [which, setWhich] = useState<'current' | 'previous'>('current');
  const [log, setLog] = useState<{ text: string; found: boolean } | null>(null);

  const load = useCallback(() => {
    void bridge
      .request<{ text: string; found: boolean }>('diag.readLog', { which })
      .then(setLog)
      .catch(() => setLog({ text: '', found: false }));
  }, [bridge, which]);
  useEffect(load, [load]);

  return (
    <Dialog
      title={t('menu.log')}
      actions={
        <>
          <Button onClick={load} data-testid="log-refresh">
            {t('log.refresh')}
          </Button>
          <Button onClick={() => void bridge.request('diag.openLogFolder').catch(() => undefined)}>{t('log.folder')}</Button>
          <Button variant="primary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </>
      }
    >
      <div className="cfg" data-testid="log-dialog">
        <label className="cfg-field">
          <span className="cfg-field__label small muted">{t('log.which')}</span>
          <select data-testid="log-which" value={which} onChange={(e) => setWhich(e.target.value as 'current' | 'previous')}>
            <option value="current">{t('log.current')}</option>
            <option value="previous">{t('log.previous')}</option>
          </select>
        </label>
        {log && !log.found ? (
          <p className="small muted">{t('log.none')}</p>
        ) : (
          <textarea data-testid="log-text" readOnly rows={16} wrap="off" spellCheck={false} value={log?.text ?? ''} />
        )}
      </div>
    </Dialog>
  );
}
