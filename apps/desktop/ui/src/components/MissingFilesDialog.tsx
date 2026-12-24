import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { BridgeError } from '../protocol/bridge';
import { useLang, useT } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

interface Missing {
  sourceId: string;
  sourceName: string;
  property: string;
  path: string;
  filter: string;
  folder: boolean;
}

/** Sources whose file settings point to nothing, with a way to choose the new place. */
export function MissingFilesDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [items, setItems] = useState<Missing[] | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => bridge.request<{ items: Missing[] }>('source.missingFiles').then((r) => r.items), [bridge]);
  useEffect(() => {
    let alive = true;
    load()
      .then((list) => alive && setItems(list))
      .catch((e: unknown) => alive && setError(describeError(lang, e)));
    return () => {
      alive = false;
    };
  }, [load, lang]);

  const choose = async (m: Missing) => {
    try {
      setError('');
      const r = await bridge.request<{ path: string }>('dialog.openFile', { mode: m.folder ? 'dir' : 'open', ...(m.filter ? { filter: m.filter } : {}) }, 600000);
      await bridge.request('source.setProperties', { sourceId: m.sourceId, settings: { [m.property]: r.path } });
      setItems(await load());
    } catch (e) {
      if (!(e instanceof BridgeError && e.message.startsWith('cancelled|'))) setError(describeError(lang, e));
    }
  };

  return (
    <Dialog title={t('missing.title')} actions={<Button onClick={onClose}>{t('common.close')}</Button>}>
      <div data-testid="missing-files">
        {error && <p className="small warning">{error}</p>}
        {items && items.length === 0 && <p>{t('missing.none')}</p>}
        {items && items.length > 0 && (
          <>
            <p className="small muted">{t('missing.intro')}</p>
            <ul className="list">
              {items.map((m) => (
                <li key={`${m.sourceId}/${m.property}`}>
                  <strong>{m.sourceName}</strong> <span className="small mono">{m.path}</span>{' '}
                  <Button small onClick={() => void choose(m)}>
                    {t('missing.choose')}
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Dialog>
  );
}
