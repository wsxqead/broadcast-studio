import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

interface State {
  active: boolean;
  registered: boolean;
}

/** Onframe's virtual camera (WP2). It can only be started once its filter is registered in Windows. */
export function VirtualCameraDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [state, setState] = useState<State>({ active: false, registered: false });
  const [error, setError] = useState('');

  const run = useCallback(
    async (cmd: 'virtualcam.get' | 'virtualcam.start' | 'virtualcam.stop') => {
      try {
        setError('');
        setState(await bridge.request<State>(cmd));
      } catch (e) {
        setError(describeError(lang, e));
      }
    },
    [bridge, lang],
  );
  useEffect(() => {
    let alive = true;
    bridge
      .request<State>('virtualcam.get')
      .then((r) => alive && setState(r))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [bridge]);

  return (
    <Dialog
      title={t('vcam.title')}
      actions={
        <>
          <span className="grow small output__error" role="alert">
            {error}
          </span>
          <Button
            disabled={!state.active && !state.registered}
            onClick={() => void run(state.active ? 'virtualcam.stop' : 'virtualcam.start')}
            data-testid="vcam-toggle"
          >
            {state.active ? t('vcam.stop') : t('vcam.start')}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {t('common.close')}
          </Button>
        </>
      }
    >
      <p className="small muted">{t('vcam.hint')}</p>
      <p>{state.active ? t('vcam.on') : t('vcam.off')}</p>
      {!state.registered && <p className="small warning">{t('vcam.unregistered')}</p>}
    </Dialog>
  );
}
