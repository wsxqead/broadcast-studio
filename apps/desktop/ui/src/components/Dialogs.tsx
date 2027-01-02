import { AppearanceFields } from './AppearanceSettings';
import { formatFps } from '../app/videoFormat';
import { EnvironmentFields } from './RecordingSettings';
import { useState } from 'react';
import { useApp } from '../app/context';
import { PRODUCT_VERSION } from '../app/product';
import { BrandMark } from '../brand/BrandMark';
import { BRAND_NAME_EN, BRAND_NAME_KO } from '../brand/brand';
import { useT, type Lang, type MessageKey, LANGUAGES } from '../i18n';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Checkbox, Field, Select } from './ui/Field';
import { Tabs } from './ui/Tabs';
import type { Theme } from './TopBar';

type SettingsTab = 'general' | 'video' | 'output' | 'audio' | 'tools' | 'system';
const SETTINGS_TABS: readonly SettingsTab[] = ['general', 'video', 'output', 'audio', 'tools', 'system'];

/**
 * Settings hub (Phase 12): groups every setting by function. Values that have
 * an editor (profile, channels, recording, audio devices, shortcuts, docks,
 * OBS import) open it from here; nothing is edited twice.
 */
export function SettingsDialog({
  onClose,
  theme,
  onTheme,
  lang,
  onLang,
  onObsImport,
}: {
  onClose: () => void;
  theme: Theme;
  onTheme: (t: Theme) => void;
  lang: Lang;
  onLang: (l: Lang) => void;
  onObsImport: () => void;
}) {
  const { state, openConfig, openHotkeys, openDocks, previewEnabled, setPreviewEnabled } = useApp();
  const t = useT();
  const [tab, setTab] = useState<SettingsTab>('general');
  const v = state.video;
  const profile = state.config?.items.profile.find((p) => p.id === state.config?.activeProfileId) as
    | { recordingPresetId?: string; audioPresetId?: string }
    | undefined;
  const link = (label: string, onClick: () => void) => (
    <div>
      <Button onClick={onClick}>{label}</Button>
    </div>
  );
  return (
    <Dialog title={t('settings.title')} className="settings" actions={<Button onClick={onClose}>{t('settings.close')}</Button>}>
      <Tabs
        idBase="settings"
        label={t('settings.title')}
        value={tab}
        onChange={(id) => setTab(id as SettingsTab)}
        items={SETTINGS_TABS.map((k) => ({ id: k, label: t(`settings.tab.${k}` as MessageKey) }))}
      />
      <div className="settings__panel" role="tabpanel" id="settings-panel" data-testid="settings-panel">
        {tab === 'general' && (
          <>
            <Field label={t('settings.theme')}>
              {(p) => (
                <Select {...p} value={theme} onChange={(e) => onTheme(e.target.value as Theme)}>
                  <option value="dark">{t('menu.theme.dark')}</option>
                  <option value="light">{t('menu.theme.light')}</option>
                </Select>
              )}
            </Field>
            <Field label={t('settings.language')} hint={t('settings.language.hint')}>
              {(p) => (
                <Select {...p} value={lang} onChange={(e) => onLang(e.target.value as Lang)}>
                  {LANGUAGES.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Checkbox checked={previewEnabled} onChange={(e) => setPreviewEnabled(e.target.checked)} label={t('menu.preview')} />
            <EnvironmentFields />
            <AppearanceFields />
          </>
        )}
        {tab === 'video' && (
          <>
            <p className="mono small">{v ? `${v.baseWidth}×${v.baseHeight} @ ${formatFps(v.fps)} fps · ${state.capabilities?.videoEncoder ?? ''}` : '-'}</p>
            <p className="small muted">{t('settings.videoHint')}</p>
            {link(t('settings.openProfile'), () => openConfig('profile', state.config?.activeProfileId))}
          </>
        )}
        {tab === 'output' && (
          <>
            <ul className="small mono">
              {state.outputOrder.length === 0 && <li>{t('settings.noOutputs')}</li>}
              {state.outputOrder.map((id) => {
                const o = state.outputs[id];
                return (
                  <li key={id}>
                    {o.name}: {o.server} · {o.profile} · key: ••••••
                  </li>
                );
              })}
            </ul>
            {link(t('settings.openStream'), () => openConfig('streamPreset'))}
            <p className="mono small">{state.recording?.path || '-'}</p>
            {link(t('settings.openRecording'), () => openConfig('recordingPreset', profile?.recordingPresetId))}
          </>
        )}
        {tab === 'audio' && link(t('settings.openAudio'), () => openConfig('audioPreset', profile?.audioPresetId))}
        {tab === 'tools' && (
          <>
            {link(t('settings.openHotkeys'), openHotkeys)}
            {link(t('settings.openDocks'), () => openDocks())}
            {link(t('settings.openObs'), onObsImport)}
            {link(t('settings.openManager'), () => openConfig('profile'))}
          </>
        )}
        {tab === 'system' && (
          <p className="mono small">
            protocol v{state.info?.protocol} · {state.info?.mode} · browser source {state.capabilities?.browserSource ? 'on' : 'off'} · QApplication{' '}
            {state.capabilities?.qtApplication ? 'on' : 'off'}
          </p>
        )}
      </div>
    </Dialog>
  );
}

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  return (
    <Dialog title={t('about.title')} actions={<Button onClick={onClose}>{t('common.close')}</Button>}>
      <div className="about__head">
        <BrandMark size={40} />
        <div>
          <strong className="about__name">{BRAND_NAME_EN}</strong> <span className="muted">· {BRAND_NAME_KO}</span>
          <div className="small muted mono">v{PRODUCT_VERSION}</div>
        </div>
      </div>
      <p className="muted">{t('about.body')}</p>
    </Dialog>
  );
}

export function CloseDialog() {
  const { state, dispatch, run } = useApp();
  const t = useT();
  const req = state.closeRequest;
  if (!req) return null;
  return (
    <Dialog
      title={t('close.title')}
      actions={
        <>
          <Button onClick={() => dispatch({ type: 'dismissClose' })}>{t('close.cancel')}</Button>
          <Button variant="danger" onClick={() => void run('app.quit', { confirmed: true })}>
            {t('close.confirm')}
          </Button>
        </>
      }
    >
      <p>{t('close.body')}</p>
      {req.outputs.length > 0 && (
        <p className="small">
          {t('close.outputs')}: {req.outputs.map((o) => state.outputs[o.id]?.name ?? o.id).join(', ')}
        </p>
      )}
      {req.recording && <p className="small">{t('close.recording')}</p>}
    </Dialog>
  );
}

export function ShutdownOverlay() {
  const { state } = useApp();
  const t = useT();
  const s = state.shutdown;
  if (!s) return null;
  return (
    <Dialog title={t('shutdown.title')} actions={<span className="small muted mono">{t('shutdown.elapsed', { s: s.elapsedS.toFixed(1) })}</span>}>
      <p>{s.phase === 'stopping' ? t('shutdown.stopping') : t('shutdown.releasing')}</p>
      <ul className="small mono">
        {s.pending.map((p) => (
          <li key={p.id}>
            {p.id === 'remux' ? t('shutdown.remux') : `${state.outputs[p.id]?.name ?? p.id}: ${t(`state.${p.state}` as MessageKey)} (${p.stateElapsedS.toFixed(1)}s)`}
          </li>
        ))}
      </ul>
      <p className="small muted">{t('outputs.stoppingHint')}</p>
    </Dialog>
  );
}
