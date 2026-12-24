import { useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { channelMonogram } from '../app/format';
import { fitInside } from '../app/resolution';
import { useLang, useT, type MessageKey } from '../i18n';
import type { PlatformInfo, ProfileDoc, StreamPresetDoc } from '../protocol/types';
import { PresetFindings, usePlatforms } from './PlatformFields';
import { ServicePicker } from './ServicePicker';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import type { ChannelDefaults } from './SetupWizard';

/**
 * "Add channel" flow (Phase 13, D-96): pick a platform, then enter the server
 * address and stream key by hand (no account, no login). Several channels of the
 * same platform are fine. The key goes straight to secret.set (Windows
 * credential manager); it is not kept in this component after saving.
 * Platform logos are not used (trademark terms not checked): text monograms.
 */
export function ChannelAddDialog({ onClose, defaults }: { onClose: () => void; defaults?: ChannelDefaults | null }) {
  const { bridge, state, openConfig } = useApp();
  const t = useT();
  const lang = useLang();
  const platforms = usePlatforms();
  const cfg = state.config;
  const profile = cfg?.items.profile.find((p) => p.id === cfg.activeProfileId) as ProfileDoc | undefined;
  // undefined = not chosen yet (the wizard's suggestion may apply), null = back to the platform list
  const [picked, setPicked] = useState<PlatformInfo | null | undefined>(undefined);
  const [name, setName] = useState('');
  const [server, setServer] = useState('');
  const [key, setKey] = useState('');
  const [mode, setMode] = useState<'shared' | 'own'>('shared');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<{ id: string; keySaved: boolean; listed: boolean } | null>(null);

  // Phase 14: the setup wizard's platform choice opens the form directly (a suggestion, not a login).
  const wanted = defaults?.platformId;
  const platform = picked !== undefined ? picked : ((wanted && platforms.find((x) => x.id === wanted)) || null);
  const setPlatform = (p: PlatformInfo | null) => setPicked(p);
  const sameCount = useMemo(
    () => (cfg?.items.streamPreset ?? []).filter((p) => (p as StreamPresetDoc).service?.adapter === platform?.id).length,
    [cfg, platform],
  );
  const choose = (p: PlatformInfo) => {
    setPlatform(p);
    setName(sameCount > 0 || p.id === 'custom-rtmp' ? '' : p.name);
    setServer('');
    setKey('');
    setError('');
  };
  const full = (profile?.outputs.length ?? 0) >= 8;
  const defaultName = platform ? `${platform.name}${(cfg?.items.streamPreset ?? []).some((p) => p.name === platform.name) ? ` ${sameCount + 1}` : ''}` : '';

  const create = async () => {
    if (!platform || !profile) return;
    setBusy(true);
    setError('');
    const value = key;
    setKey(''); // the key does not stay in the UI
    try {
      // Output size: the profile's output (or canvas) size, fitted to a sane default.
      const w0 = profile.video.outputWidth || profile.video.baseWidth;
      const h0 = profile.video.outputHeight || profile.video.baseHeight;
      const [w, h] = fitInside(w0, h0, 1920, 1920);
      const video: Record<string, unknown> = { width: w, height: h, encoderMode: mode };
      if (platform.keyintRecSec > 0) video.keyintSec = platform.keyintRecSec;
      if (defaults?.bitrateKbps) video.bitrateKbps = defaults.bitrateKbps;
      if (defaults?.encoder) video.encoder = defaults.encoder;
      const data = { name: name.trim() || defaultName, service: { adapter: platform.id, settings: { server: server.trim() } }, video };
      const r = await bridge.request<{ id: string; addedToProfile?: boolean }>('config.create', { kind: 'streamPreset', addToProfileId: profile.id, data });
      let keySaved = false;
      if (value) {
        await bridge.request('secret.set', { presetId: r.id, value });
        keySaved = true;
      }
      setCreated({ id: r.id, keySaved, listed: r.addedToProfile !== false });
    } catch (e) {
      setError(describeError(lang, e));
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <Dialog
        title={t('p13.add.doneTitle')}
        className="channel-add"
        actions={
          <>
            <Button onClick={() => (onClose(), openConfig('streamPreset', created.id))}>{t('p13.add.openDetail')}</Button>
            <Button variant="primary" onClick={onClose} data-testid="channel-add-close">
              {t('common.close')}
            </Button>
          </>
        }
      >
        <p data-testid="channel-add-done">{created.keySaved ? t('p13.add.doneKey') : t('p13.add.doneNoKey')}</p>
        {!created.listed && <p className="small output__error">{t('p13.add.limit')}</p>}
        <PresetFindings presetId={created.id} draft={null} refreshKey={`${created.keySaved}`} />
      </Dialog>
    );
  }

  return (
    <Dialog
      title={t('p13.add.title')}
      className="channel-add"
      actions={
        <>
          {platform && (
            <Button onClick={() => setPlatform(null)} disabled={busy}>
              {t('p13.add.back')}
            </Button>
          )}
          <span className="grow small output__error" role="alert">
            {error}
          </span>
          <Button onClick={onClose} disabled={busy}>
            {t('close.cancel')}
          </Button>
          {platform && (
            <Button variant="primary" disabled={busy || !profile || full} title={full ? t('p13.add.limit') : undefined} onClick={() => void create()} data-testid="channel-add-create">
              {t('p13.add.create')}
            </Button>
          )}
        </>
      }
    >
      {!platform ? (
        <div data-testid="channel-add-pick">
          <p className="small muted">{t('p13.add.pickHint')}</p>
          <div className="platform-grid">
            {platforms.map((p) => (
              <button key={p.id} type="button" className="platform-card" data-testid={`platform-card-${p.id}`} onClick={() => choose(p)}>
                <span className="rail-tile__icon" aria-hidden="true">
                  {channelMonogram(p.name)}
                </span>
                <span className="platform-card__name">{p.name}</span>
                {p.verified ? <Badge tone="ok">{t('p13.add.verified')}</Badge> : <Badge tone="warn">{t('platform.unverified')}</Badge>}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="channel-add__form" data-testid="channel-add-form">
          <div className="small platform-note" data-testid="channel-add-note">
            <strong>{platform.name}</strong> · {platform.verified ? t('platform.verified', { d: platform.checked }) : t('platform.unverified')}
            <div className="muted">{platform.note}</div>
            {platform.source && <div className="mono muted">{platform.source}</div>}
            <div className="muted">{t(`p13.add.account.${platform.account}` as MessageKey)}</div>
          </div>
          <label className="cfg-field">
            <span className="cfg-field__label small muted">{t('p13.add.name')}</span>
            <input type="text" value={name} placeholder={defaultName} maxLength={48} data-testid="channel-add-name" onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="cfg-field">
            <span className="cfg-field__label small muted">{t('cfg.server')}</span>
            <input type="text" value={server} spellCheck={false} placeholder="rtmps://…" data-testid="channel-add-server" onChange={(e) => setServer(e.target.value)} />
            {platform.serverHint && (
              <span className="small muted">
                {t('p13.add.serverHint', { s: platform.serverHint })}{' '}
                <Button small onClick={() => setServer(platform.serverHint)} data-testid="channel-add-use-hint">
                  {t('p13.add.useHint')}
                </Button>
              </span>
            )}
          </label>
          <div className="cfg-field">
            <ServicePicker onPick={setServer} />
          </div>
          <label className="cfg-field">
            <span className="cfg-field__label small muted">{t('cfg.key')}</span>
            <input type="password" autoComplete="off" value={key} placeholder={t('cfg.keyPlaceholder')} data-testid="channel-add-key" onChange={(e) => setKey(e.target.value)} />
            <span className="small muted">{t('p13.add.keyHint')}</span>
          </label>
          <label className="cfg-field">
            <span className="cfg-field__label small muted">{t('p13.encoder.mode')}</span>
            <select value={mode} data-testid="channel-add-mode" onChange={(e) => setMode(e.target.value as 'shared' | 'own')}>
              <option value="shared">{t('p13.encoder.shared')}</option>
              <option value="own">{t('p13.encoder.own')}</option>
            </select>
            <span className="small muted">{t('p13.encoder.modeHint')}</span>
          </label>
          {full && <p className="small output__error">{t('p13.add.limit')}</p>}
          <p className="small muted">{t('p13.add.sizeNote')}</p>
          {defaults?.bitrateKbps && (
            <p className="small muted" data-testid="channel-add-wizard-note">
              {t('p14.add.fromWizard', { kbps: defaults.bitrateKbps, enc: defaults.encoder ?? '' })}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
