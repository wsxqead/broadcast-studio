import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { cleanAppearance, saveAppearance, type Appearance } from '../app/appearance';
import { useT, type MessageKey } from '../i18n';
import type { AppSettings } from '../protocol/types';

const PRIORITIES = ['High', 'AboveNormal', 'Normal', 'BelowNormal', 'Idle'] as const;

/** Appearance, accessibility and window options (program settings, WP2 bundle 4). */
export function AppearanceFields() {
  const { bridge } = useApp();
  const t = useT();
  const [s, setS] = useState<AppSettings | null>(null);
  const [captureSupported, setCaptureSupported] = useState(true);
  useEffect(() => {
    void bridge.request<AppSettings>('settings.get').then(setS);
    void bridge
      .request<{ captureExclusionSupported: boolean }>('window.get')
      .then((w) => setCaptureSupported(w.captureExclusionSupported))
      .catch(() => undefined);
  }, [bridge]);
  if (!s) return null;
  const save = (patch: Partial<AppSettings>) => {
    const next = { ...s, ...patch };
    setS(next);
    saveAppearance(cleanAppearance(next));
    void bridge.request('settings.set', patch).catch(() => undefined);
  };
  const a: Appearance = cleanAppearance(s);
  const check = (key: 'highContrast' | 'colorAssist' | 'alwaysOnTop' | 'hideFromCapture' | 'hotkeyStopSingle', label: MessageKey, disabled = false) => (
    <label className="small">
      <input type="checkbox" data-testid={`opt-${key}`} checked={!!s[key]} disabled={disabled} onChange={(e) => save({ [key]: e.target.checked })} /> {t(label)}
    </label>
  );
  return (
    <>
      <fieldset className="cfg" data-testid="appearance">
        <legend>{t('b4.appearance.title')}</legend>
        <label className="cfg-field">
          <span className="cfg-field__label small muted">{t('b4.appearance.text')}</span>
          <select data-testid="opt-textScale" value={a.textScale} onChange={(e) => save({ textScale: e.target.value })}>
            {['90', '100', '115', '130'].map((v) => (
              <option key={v} value={v}>
                {v}%
              </option>
            ))}
          </select>
        </label>
        <label className="cfg-field">
          <span className="cfg-field__label small muted">{t('b4.appearance.density')}</span>
          <select data-testid="opt-density" value={a.density} onChange={(e) => save({ density: e.target.value })}>
            {(['compact', 'normal', 'comfortable'] as const).map((v) => (
              <option key={v} value={v}>
                {t(`b4.density.${v}`)}
              </option>
            ))}
          </select>
        </label>
        {check('highContrast', 'b4.appearance.contrast')}
        {check('colorAssist', 'b4.appearance.cvd')}
      </fieldset>
      <fieldset className="cfg" data-testid="window-options">
        <legend>{t('b4.window.title')}</legend>
        {check('alwaysOnTop', 'b4.window.onTop')}
        {check('hideFromCapture', 'b4.window.hide', !captureSupported)}
        <p className="small muted">{t(captureSupported ? 'b4.window.hideHint' : 'b4.window.hideUnsupported')}</p>
        <label className="cfg-field">
          <span className="cfg-field__label small muted">{t('b4.window.priority')}</span>
          <select data-testid="opt-processPriority" value={s.processPriority ?? 'Normal'} onChange={(e) => save({ processPriority: e.target.value })}>
            {PRIORITIES.map((v) => (
              <option key={v} value={v}>
                {t(`b4.priority.${v}`)}
              </option>
            ))}
          </select>
        </label>
        <p className="small muted">{t('b4.window.priorityHint')}</p>
        <label className="cfg-field">
          <span className="cfg-field__label small muted">{t('b4.window.hotkeyFocus')}</span>
          <select data-testid="opt-hotkeyFocus" value={s.hotkeyFocus ?? 'always'} onChange={(e) => save({ hotkeyFocus: e.target.value as NonNullable<AppSettings['hotkeyFocus']> })}>
            {(['always', 'offInFocus', 'offOutOfFocus'] as const).map((v) => (
              <option key={v} value={v}>
                {t(`b4.hotkeyFocus.${v}`)}
              </option>
            ))}
          </select>
        </label>
        {check('hotkeyStopSingle', 'b4.window.stopSingle')}
        <p className="small muted">{t('b4.window.stopHint')}</p>
      </fieldset>
    </>
  );
}
