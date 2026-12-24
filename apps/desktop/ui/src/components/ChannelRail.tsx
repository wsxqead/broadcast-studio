import { useRef, useState } from 'react';
import { useApp } from '../app/context';
import { useDock } from '../app/dockState';
import { channelMonogram as monogram, formatBytes, formatDuration, formatKbps } from '../app/format';
import { useT, type MessageKey } from '../i18n';
import type { ConfigSnapshot, OutputInfo, PlatformInfo, ProfileDoc, SessionState, StreamPresetDoc } from '../protocol/types';
import { PlatformMark } from './PlatformMark';
import { usePlatforms } from './PlatformFields';
import { canStart, canStop, stateTone } from './stateTone';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Icon, type IconName } from './ui/Icon';
import { IconButton } from './ui/IconButton';
import { Popover } from './ui/Popover';
import { Tooltip } from './ui/Tooltip';
import { usePending } from './usePending';

function adapterOf(cfg: ConfigSnapshot | null | undefined, id: string): string {
  const sp = cfg?.items.streamPreset.find((x) => x.id === id) as StreamPresetDoc | undefined;
  return sp?.service.adapter ?? 'custom-rtmp';
}

function platformName(cfg: ConfigSnapshot | null | undefined, platforms: PlatformInfo[], id: string): string {
  const adapter = adapterOf(cfg, id);
  return platforms.find((p) => p.id === adapter)?.name ?? adapter;
}

const STATE_ICON: Partial<Record<SessionState, IconName>> = {
  Streaming: 'live',
  Starting: 'refresh',
  Connecting: 'refresh',
  Reconnecting: 'refresh',
  Stopping: 'stop',
  Failed: 'error',
};

function ChannelTile({ o, platform, adapter, selected, onSelect }: { o: OutputInfo; platform: string; adapter: string; selected: boolean; onSelect: (el: HTMLElement) => void }) {
  const t = useT();
  const stateText = t(`state.${o.state}`);
  const uptime = o.state === 'Streaming' || o.state === 'Reconnecting' ? ` · ${formatDuration(o.uptimeS)}` : '';
  const icon = STATE_ICON[o.state];
  return (
    <Tooltip text={`${o.name} · ${platform} · ${stateText}${uptime}`}>
      <button
        type="button"
        className={`rail-tile${selected ? ' is-selected' : ''}`}
        data-state={o.state}
        data-testid="channel-tile"
        aria-label={`${o.name}: ${stateText}`}
        aria-expanded={selected}
        onClick={(e) => onSelect(e.currentTarget)}
      >
        <span className="rail-tile__icon" aria-hidden="true">
          {monogram(o.name)}
        </span>
        <PlatformMark adapter={adapter} size="sm" />
        <span className="rail-tile__state">
          {icon && <Icon name={icon} size={10} />}
          {t(`rail.s.${o.state}` as MessageKey)}
        </span>
      </button>
    </Tooltip>
  );
}

/** Details and per-channel controls: opened on demand beside the rail (over the preview, cut out of it). */
function ChannelDetail({ o, profile, anchor, platform, adapter, onClose }: { o: OutputInfo; profile: ProfileDoc | undefined; anchor: HTMLElement | null; platform: string; adapter: string; onClose: () => void }) {
  const { run, actions, state, openConfig } = useApp();
  const t = useT();
  const [pending, wrap] = usePending();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const hasKey = !!state.config?.secrets.some((s) => s.id === o.id);
  const inStartAll = profile?.outputs.find((x) => x.streamPresetId === o.id)?.enabled ?? true;
  const idle = o.state === 'Idle' || o.state === 'Failed';
  // A preset still listed in the profile cannot be deleted (reference integrity): remove it there first.
  const deleteChannel = async () => {
    let ok = true;
    if (profile?.outputs.some((x) => x.streamPresetId === o.id))
      ok = await run('config.update', { kind: 'profile', id: profile.id, data: { outputs: profile.outputs.filter((x) => x.streamPresetId !== o.id) } });
    if (ok) ok = await run('config.delete', { kind: 'streamPreset', id: o.id });
    setConfirmDelete(false);
    if (ok) onClose();
  };
  const stopping = o.state === 'Stopping';
  return (
    <Popover anchor={anchor} label={t('rail.detail', { name: o.name })} placement="right" className="rail-detail" onClose={onClose}>
      <div data-testid="channel-detail">
        <div className="rail-detail__head">
          <span className="rail-tile__icon rail-tile__icon--sm" aria-hidden="true">
            {monogram(o.name)}
          </span>
          <span className="rail-detail__title">
            {renaming !== null ? (
              <span className="cfg-row">
                <input type="text" value={renaming} autoFocus maxLength={48} data-testid="channel-rename-input" onChange={(e) => setRenaming(e.target.value)} />
                <Button
                  small
                  variant="primary"
                  disabled={pending || !renaming.trim()}
                  data-testid="channel-rename-save"
                  onClick={() => wrap(async () => { if (await run('config.rename', { kind: 'streamPreset', id: o.id, name: renaming.trim() })) setRenaming(null); })}
                >
                  {t('cfg.save')}
                </Button>
              </span>
            ) : (
              <strong>{o.name}</strong>
            )}
            <span className="small muted mono rail-detail__sub">
              <PlatformMark adapter={adapter} size="sm" /> {platform} · {o.server} · {o.profile}
            </span>
          </span>
          <IconButton icon="close" label={t('rail.close')} small onClick={onClose} />
        </div>
        <div className="rail-detail__state">
          <Badge tone={stateTone(o.state)} title={stopping ? t('outputs.stoppingHint') : undefined}>
            {stopping ? t('outputs.stopping', { s: o.stateElapsedS.toFixed(1) }) : t(`state.${o.state}`)}
          </Badge>
          <span className="mono small">{o.state === 'Streaming' || o.state === 'Reconnecting' ? formatDuration(o.uptimeS) : '--:--:--'}</span>
          <span className="grow" />
          {canStop(o.state) || stopping ? (
            <Button small icon="stop" disabled={pending || stopping || !!state.shutdown} onClick={() => wrap(() => actions.outputStop(o.id))} data-testid="channel-stop">
              {t('outputs.stop')}
            </Button>
          ) : (
            <Button
              small
              variant="primary"
              icon="play"
              disabled={pending || !canStart(o.state) || !state.engineReady || !!state.shutdown}
              onClick={() => wrap(() => actions.outputStart(o.id))}
              data-testid="channel-start"
            >
              {o.state === 'Failed' ? t('rail.retry') : t('outputs.start')}
            </Button>
          )}
        </div>
        {o.state === 'Reconnecting' && (
          <div className="small" data-testid="channel-reconnect">
            {o.retryMax > 0 ? t('p13.rec.progress', { n: o.reconnectAttempt, max: o.retryMax }) : t('p13.rec.progressNoMax', { n: o.reconnectAttempt })}
          </div>
        )}
        {o.state === 'Failed' && o.errorKind && (
          <div className="output__error small" data-testid="channel-error-kind" data-kind={o.errorKind}>
            {t(`p13.err.${o.errorKind}` as MessageKey)}
            {o.errorKind === 'disconnected' && o.retryMax > 0 ? ` ${t('p13.err.exhausted', { max: o.retryMax })}` : ''}
          </div>
        )}
        {o.lastError && (
          <div className="output__error small">
            {t('outputs.lastError')}: {o.lastError}
          </div>
        )}
        {o.state !== 'Idle' && o.state !== 'Failed' && (
        <dl className="rail-detail__stats small">
          <div>
            <dt>{t('outputs.bitrate')}</dt>
            <dd className="mono">{formatKbps(o.kbps)}</dd>
          </div>
          <div>
            <dt>{t('outputs.dropped')}</dt>
            <dd className="mono">{o.droppedFrames}</dd>
          </div>
          <div>
            <dt>{t('outputs.reconnects')}</dt>
            <dd className="mono">{o.reconnects}</dd>
          </div>
          <div>
            <dt>{t('p13.ch.uptime')}</dt>
            <dd className="mono">{formatDuration(o.uptimeS)}</dd>
          </div>
          <div>
            <dt>{t('p13.ch.frames')}</dt>
            <dd className="mono">{o.frames}</dd>
          </div>
          <div>
            <dt>{t('p13.ch.sent')}</dt>
            <dd className="mono">{formatBytes(o.bytesTotal)}</dd>
          </div>
          <div className="rail-detail__wide">
            <dt>{t('outputs.encoder')}</dt>
            <dd className="mono">
              {o.videoEncoder ? `${o.videoEncoder} (${o.videoShared ? t('outputs.shared') : t('outputs.own')}${o.audioShared ? `, ${t('outputs.audioShared')}` : ''})` : '-'}
            </dd>
          </div>
        </dl>
        )}
        {(!hasKey || !inStartAll) && (
          <div className="rail-detail__flags">
            {!hasKey && <Badge tone="warn">{t('outputs.noKey')}</Badge>}
            {!inStartAll && <Badge>{t('outputs.excluded')}</Badge>}
          </div>
        )}
        <div className="rail-detail__actions">
          <Button small icon="edit" onClick={() => openConfig('streamPreset', o.id)}>
            {t('outputs.edit')}
          </Button>
          <Button small icon="edit" disabled={!idle || renaming !== null} data-testid="channel-rename" onClick={() => setRenaming(o.name)}>
            {t('cfg.rename')}
          </Button>
          <Button
            small
            icon="trash"
            disabled={!idle || !profile || !!state.shutdown}
            onClick={() =>
              profile &&
              void run('config.update', { kind: 'profile', id: profile.id, data: { outputs: profile.outputs.filter((x) => x.streamPresetId !== o.id) } })
            }
          >
            {t('outputs.removeFromProfile')}
          </Button>
          <Button small variant="danger" icon="trash" disabled={!idle || !!state.shutdown} data-testid="channel-delete" onClick={() => setConfirmDelete(true)}>
            {t('cfg.delete')}
          </Button>
        </div>
        {confirmDelete && (
          <div className="cfg-confirm small" data-testid="channel-delete-confirm">
            <span>{t('p13.ch.deleteConfirm', { name: o.name })}</span>
            <Button small variant="danger" data-testid="channel-delete-yes" onClick={() => void deleteChannel()}>
              {t('cfg.delete')}
            </Button>
            <Button small onClick={() => setConfirmDelete(false)}>
              {t('close.cancel')}
            </Button>
          </div>
        )}
        {stopping && <p className="small muted rail-detail__note">{t('outputs.stoppingHint')}</p>}
      </div>
    </Popover>
  );
}

/**
 * Compact channel rail (Phase 12): one fixed-width column of channel tiles
 * (platform letter + state), details and controls on demand, and the add
 * button always at the bottom. Many channels scroll inside the rail.
 */
export function ChannelRail() {
  const { state, openChannelAdd } = useApp();
  const { layout, toggle } = useDock();
  // A panel counts as shown when it is in the main window or in its own window.
  const shown = {
    scenes: !layout.hidden.includes('scenes'),
    sources: !layout.hidden.includes('sources'),
    mixer: !layout.hidden.includes('mixer'),
  };
  const t = useT();
  const platforms = usePlatforms();
  const cfg = state.config;
  const profile = cfg?.items.profile.find((p) => p.id === cfg.activeProfileId) as ProfileDoc | undefined;
  const [open, setOpen] = useState<{ id: string; el: HTMLElement } | null>(null);
  const railRef = useRef<HTMLElement>(null);
  // Tiles follow the profile's order (the engine lists outputs by id).
  const rank = (id: string) => {
    const i = profile?.outputs.findIndex((o) => o.streamPresetId === id) ?? -1;
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const ordered = [...state.outputOrder].sort((a, b) => rank(a) - rank(b));
  const live = ordered.filter((id) => ['Streaming', 'Reconnecting'].includes(state.outputs[id]?.state)).length;
  const current = open ? state.outputs[open.id] : undefined;
  return (
    <aside className="area-rail rail" data-guide="rail" ref={railRef} data-popover-edge aria-label={t('rail.title')} data-testid="channel-rail">
      <div className="rail__head" title={t('rail.count', { live, total: ordered.length })}>
        <Icon name="live" size={14} />
        <span className="mono small">
          {live}/{ordered.length}
        </span>
      </div>
      <div className="rail__list" data-testid="channel-list">
        {ordered.map((id) => {
          const o = state.outputs[id];
          return o ? (
            <ChannelTile
              key={id}
              o={o}
              platform={platformName(cfg, platforms, id)}
              adapter={adapterOf(cfg, id)}
              selected={open?.id === id}
              onSelect={(el) => setOpen((cur) => (cur?.id === id ? null : { id, el }))}
            />
          ) : null;
        })}
        {ordered.length === 0 && <span className="small muted rail__empty">{t('rail.empty')}</span>}
      </div>
      <div className="rail__foot">
        <IconButton icon="plus" label={t('rail.add')} variant="default" disabled={!profile || !!state.shutdown} onClick={openChannelAdd} data-testid="channel-add" data-guide="channel-add" />
      </div>
      <div className="rail__panels" role="group" aria-label={t('rail.panels')} data-testid="rail-panels">
        {(
          [
            ['scenes', 'scene'],
            ['sources', 'source'],
            ['mixer', 'speaker'],
          ] as const
        ).map(([key, icon]) => (
          <IconButton
            key={key}
            icon={icon}
            label={t(shown[key] ? 'rail.panelHide' : 'rail.panelShow', { name: t(`rail.panel.${key}` as MessageKey) })}
            active={shown[key]}
            onClick={() => toggle(key)}
            data-testid={`panel-toggle-${key}`}
          />
        ))}
      </div>
      {open && current && (
        <ChannelDetail
          key={open.id}
          o={current}
          profile={profile}
          anchor={open.el}
          platform={platformName(cfg, platforms, open.id)}
          adapter={adapterOf(cfg, open.id)}
          onClose={() => setOpen(null)}
        />
      )}
    </aside>
  );
}
