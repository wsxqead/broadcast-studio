import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

/** Saves the Program picture as a PNG when it opens and says where it went (WP2). */
export function ScreenshotDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [file, setFile] = useState('');
  const [error, setError] = useState('');
  const taken = useRef(false);

  useEffect(() => {
    if (taken.current) return; // one picture per opening
    taken.current = true;
    bridge
      .request<{ file: string }>('screenshot.take')
      .then((r) => setFile(r.file))
      .catch((e: unknown) => setError(describeError(lang, e)));
  }, [bridge, lang]);

  return (
    <Dialog
      title={t('menu.screenshot')}
      actions={
        <Button variant="primary" onClick={onClose} data-testid="screenshot-close">
          {t('common.close')}
        </Button>
      }
    >
      {file && <p data-testid="screenshot-saved">{t('screenshot.saved', { file })}</p>}
      {error && (
        <p className="small output__error" role="alert">
          {error}
        </p>
      )}
    </Dialog>
  );
}
