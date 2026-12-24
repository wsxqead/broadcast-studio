import { useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

/** Diagnostic report (WP2): written only after the user agrees, to a file they choose. Nothing is sent. */
export function DiagExportDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState('');
  const [error, setError] = useState('');

  const save = async () => {
    setBusy(true);
    setError('');
    setFile('');
    try {
      // The host opens a save dialog, so this waits for the user.
      const r = await bridge.request<{ file: string }>('diag.export', { consent: true }, 600_000);
      setFile(r.file);
    } catch (e) {
      setError(describeError(lang, e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('diag.title')}
      actions={
        <>
          <span className="grow small output__error" role="alert">
            {error}
          </span>
          <Button disabled={!agreed || busy} onClick={() => void save()} data-testid="diag-save">
            {t('diag.save')}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </>
      }
    >
      <p>{t('diag.hint')}</p>
      <p className="small muted">{t('diag.includes')}</p>
      <label className="small">
        <input type="checkbox" checked={agreed} data-testid="diag-consent" onChange={(e) => setAgreed(e.target.checked)} /> {t('diag.consent')}
      </label>
      {file && <p data-testid="diag-done">{t('diag.done', { file })}</p>}
    </Dialog>
  );
}
