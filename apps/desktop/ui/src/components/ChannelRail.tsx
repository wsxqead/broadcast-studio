import { useRef, useState } from 'react';
import { useApp } from '../app/context';
import { channelMonogram as monogram, formatDuration, formatKbps } from '../app/format';
import { useT, type MessageKey } from '../i18n';
import type { ConfigSnapshot, OutputInfo, PlatformInfo, ProfileDoc, SessionState, StreamPresetDoc } from '../protocol/types';
import { usePlatforms } from './PlatformFields';
import { canStart, canStop, stateTone } from './stateTone';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Icon, type IconName } from './ui/Icon';
import { IconButton } from './ui/IconButton';
import { Popover } from './ui/Popover';
import { Tooltip } from './ui/Tooltip';
import { usePending } from './usePending';

function platformName(cfg: ConfigSnapshot | null | undefined, platforms: PlatformInfo[], id: string): string {
  const sp = cfg?.items.streamPreset.find((x) => x.id === id) as StreamPresetDoc | undefined;
  const adapter = sp?.service.adapter ?? 'custom-rtmp';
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

function ChannelTile({ o, platform, selected, onSelect }: { o: OutputInfo; platform: string; selected: boolean; onSelect: (el: HTMLElement) => void }) {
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
        <span className="rail-tile__state">
          {icon && <Icon name={icon} size={10} />}
          {t(`rail.s.${o.state}` as MessageKey)}
        </span>
      </button>
    </Tooltip>
  );
}

/** Details and per-channel controls: opened on demand beside the rail (over the preview, cut out of it). */
function ChannelDetail({ o, profile, anchor, platform, onClose }: { o: OutputInfo; profile: ProfileDoc | undefined; anchor: HTMLElement | null; platform: string; onClose: () => void }) {
  const { run, actions, state, openConfig } = useApp();
  const t = useT();
  const [pending, wrap] = usePending();
  const hasKey = !!state.config?.secrets.some((s) => s.id === o.id);
  const inStartAll = profile?.outputs.find((x) => x.streamPresetId === o.id)?.enabled ?? true;
  const idle = o.state === 'Idle' || o.state === 'Failed';
  const stopping = o.state === 'Stopping';
  return (
    <Popover anchor={anchor} label={t('rail.detail', { name: o.name })} placement="left" className="rail-detail" onClose={onClose}>
      <div data-testid="channel-detail">
        <div className="rail-detail__head">
          <span className="rail-tile__icon rail-tile__icon--sm" aria-hidden="true">
            {monogram(o.name)}
          </span>
          <span className="rail-detail__title">
            <strong>{o.name}</strong>
            <span className="small muted mono rail-detail__sub">
              {platform} · {o.server} · {o.profile}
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
        </div>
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
  const { state, bridge, openConfig } = useApp();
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
  const add = () =>
    bridge
      .request<{ id: string }>('config.create', { kind: 'streamPreset', addToProfileId: profile?.id ?? '' })
      .then((r) => openConfig('streamPreset', r.id))
      .catch(() => openConfig('streamPreset'));
  const current = open ? state.outputs[open.id] : undefined;
  return (
    <aside className="area-rail rail" ref={railRef} data-popover-edge aria-label={t('rail.title')} data-testid="channel-rail">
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
              selected={open?.id === id}
              onSelect={(el) => setOpen((cur) => (cur?.id === id ? null : { id, el }))}
            />
          ) : null;
        })}
        {ordered.length === 0 && <span className="small muted rail__empty">{t('rail.empty')}</span>}
      </div>
      <div className="rail__foot">
        <IconButton icon="plus" label={t('rail.add')} variant="default" disabled={!profile || !!state.shutdown} onClick={() => void add()} data-testid="channel-add" />
      </div>
      {open && current && (
        <ChannelDetail
          key={open.id}
          o={current}
          profile={profile}
          anchor={open.el}
          platform={platformName(cfg, platforms, open.id)}
          onClose={() => setOpen(null)}
        />
      )}
    </aside>
  );
}
