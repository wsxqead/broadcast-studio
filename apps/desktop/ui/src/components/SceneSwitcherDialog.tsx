import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

interface Settings {
  enabled: boolean;
  intervalMs: number;
  otherwise: string;
  rules: { window: string; scene: string }[];
}

/** Automatic scene switching by the title of the window in front (WP2). Saved only with the button. */
export function SceneSwitcherDialog({ onClose }: { onClose: () => void }) {
  const { bridge, state } = useApp();
  const t = useT();
  const lang = useLang();
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const scenes = state.scenes?.scenes ?? [];

  useEffect(() => {
    let alive = true;
    bridge
      .request<Settings>('switcher.get')
      .then((r) => alive && setS(r))
      .catch((e) => alive && setError(describeError(lang, e)));
    return () => {
      alive = false;
    };
  }, [bridge, lang]);

  const edit = (patch: Partial<Settings>) => {
    setSaved(false);
    setS((cur) => (cur ? { ...cur, ...patch } : cur));
  };
  const rule = (i: number, patch: Partial<Settings['rules'][number]>) => edit({ rules: (s?.rules ?? []).map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const save = async () => {
    if (!s) return;
    try {
      setError('');
      setS(await bridge.request<Settings>('switcher.set', { ...s, rules: s.rules.filter((r) => r.window) }));
      setSaved(true);
    } catch (e) {
      setError(describeError(lang, e));
    }
  };
  // A scene that is gone (or of another collection) stays selectable so saving does not change it silently.
  const sceneOptions = (value: string) => [...new Set([...scenes.map((x) => x.name), ...(value ? [value] : [])])].map((n) => <option key={n} value={n}>{n}</option>);

  return (
    <Dialog
      className="ui-dialog--wide"
      title={t('b5.switcher.title')}
      actions={
        <>
          <span className="grow small output__error" role="alert">
            {error || (saved ? t('b5.switcher.saved') : '')}
          </span>
          <Button variant="primary" disabled={!s} onClick={() => void save()} data-testid="switcher-save">
            {t('cfg.save')}
          </Button>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </>
      }
    >
      <p className="small muted">{t('b5.switcher.intro')}</p>
      {s && (
        <div data-testid="switcher-dialog">
          <label className="cfg-row small">
            <input type="checkbox" checked={s.enabled} onChange={(e) => edit({ enabled: e.target.checked })} data-testid="switcher-enabled" />
            {t('b5.switcher.enable')}
          </label>
          <label className="cfg-row small">
            {t('b5.switcher.interval')}
            <input type="number" min={100} max={10000} step={100} value={s.intervalMs} onChange={(e) => edit({ intervalMs: Number(e.target.value) })} />
          </label>
          {s.rules.map((r, i) => (
            <div className="cfg-row small" key={i}>
              <input className="grow" value={r.window} maxLength={256} aria-label={t('b5.switcher.window')} placeholder={t('b5.switcher.window')} onChange={(e) => rule(i, { window: e.target.value })} data-testid="switcher-window" />
              <select value={r.scene} aria-label={t('b5.switcher.scene')} onChange={(e) => rule(i, { scene: e.target.value })} data-testid="switcher-scene">
                {sceneOptions(r.scene)}
              </select>
              <Button small onClick={() => edit({ rules: s.rules.filter((_, j) => j !== i) })}>
                {t('b5.switcher.remove')}
              </Button>
            </div>
          ))}
          <Button small disabled={s.rules.length >= 50 || scenes.length === 0} onClick={() => edit({ rules: [...s.rules, { window: '', scene: scenes[0]?.name ?? '' }] })} data-testid="switcher-add">
            {t('b5.switcher.add')}
          </Button>
          <label className="cfg-row small">
            {t('b5.switcher.otherwise')}
            <select value={s.otherwise} onChange={(e) => edit({ otherwise: e.target.value })}>
              <option value="">{t('b5.switcher.stay')}</option>
              {sceneOptions(s.otherwise)}
            </select>
          </label>
        </div>
      )}
    </Dialog>
  );
}
