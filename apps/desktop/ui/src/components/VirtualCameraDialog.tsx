import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

interface State {
  active: boolean;
  registered: boolean;
  type?: 'program' | 'scene' | 'source';
  name?: string;
  scenes?: { name: string }[];
  sources?: { name: string }[];
}

/** Onframe's virtual camera (WP2). It can only be started once its filter is registered in Windows. */
export function VirtualCameraDialog({ onClose }: { onClose: () => void }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [state, setState] = useState<State>({ active: false, registered: false });
  const [error, setError] = useState('');

  const run = useCallback(
    async (cmd: 'virtualcam.get' | 'virtualcam.start' | 'virtualcam.stop' | 'virtualcam.set', params?: Record<string, unknown>) => {
      try {
        setError('');
        setState(await bridge.request<State>(cmd, params));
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

  const type = state.type ?? 'program';
  const names = (type === 'scene' ? state.scenes : state.sources)?.map((e) => e.name) ?? [];
  // Choosing a kind picks its first entry: "scene" without a name would mean nothing.
  const choose = (next: string) => {
    const first = (next === 'scene' ? state.scenes : state.sources)?.[0]?.name ?? '';
    void run('virtualcam.set', next === 'program' ? { type: next } : { type: next, name: first });
  };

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
      <p>
        <label>
          {t('vcam.target')}{' '}
          <select value={type} onChange={(e) => choose(e.target.value)} data-testid="vcam-type">
            <option value="program">{t('vcam.program')}</option>
            <option value="scene" disabled={!state.scenes?.length}>
              {t('vcam.scene')}
            </option>
            <option value="source" disabled={!state.sources?.length}>
              {t('vcam.source')}
            </option>
          </select>
        </label>{' '}
        {type !== 'program' && (
          <select
            aria-label={t(type === 'scene' ? 'vcam.scene' : 'vcam.source')}
            value={state.name ?? ''}
            onChange={(e) => void run('virtualcam.set', { type, name: e.target.value })}
            data-testid="vcam-name"
          >
            {!names.includes(state.name ?? '') && <option value={state.name ?? ''}>{state.name}</option>}
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        )}
      </p>
      <p>{state.active ? t('vcam.on') : t('vcam.off')}</p>
      {!state.registered && <p className="small warning">{t('vcam.unregistered')}</p>}
    </Dialog>
  );
}
