import { useApp } from '../app/context';
import { formatDuration, formatKbps } from '../app/format';
import { useT } from '../i18n';
import type { ConfigSnapshot, OutputInfo, PlatformInfo, ProfileDoc, StreamPresetDoc } from '../protocol/types';
import { configName } from './ConfigManager';
import { canStart, canStop, stateTone } from './stateTone';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { usePlatforms } from './PlatformFields';
import { Panel } from './ui/Panel';
import { usePending } from './usePending';

function platformName(cfg: ConfigSnapshot | null | undefined, platforms: PlatformInfo[], id: string): string {
  const sp = cfg?.items.streamPreset.find((x) => x.id === id) as StreamPresetDoc | undefined;
  const adapter = sp?.service.adapter ?? 'custom-rtmp';
  return platforms.find((p) => p.id === adapter)?.name ?? adapter;
}

function OutputCard({ o, profile }: { o: OutputInfo; profile: ProfileDoc | undefined }) {
  const { run, actions, state, openConfig } = useApp();
  const platforms = usePlatforms();
  const hasKey = !!state.config?.secrets.some((s) => s.id === o.id);
  const inStartAll = profile?.outputs.find((x) => x.streamPresetId === o.id)?.enabled ?? true;
  const idle = o.state === 'Idle' || o.state === 'Failed';
  const t = useT();
  const [pending, wrap] = usePending();
  const stopping = o.state === 'Stopping';
  return (
    <article className="output" data-state={o.state}>
      <div className="output__head">
        <div className="output__title">
          <div className="output__name">{o.name}</div>
          <div className="small muted mono">
            {platformName(state.config, platforms, o.id)} · {o.server} · {o.profile}
          </div>
        </div>
        <Badge tone={stateTone(o.state)} title={stopping ? t('outputs.stoppingHint') : undefined}>
          {stopping ? t('outputs.stopping', { s: o.stateElapsedS.toFixed(1) }) : t(`state.${o.state}`)}
        </Badge>
        {canStop(o.state) || stopping ? (
          <Button small icon="stop" disabled={pending || stopping || !!state.shutdown} onClick={() => wrap(() => actions.outputStop(o.id))}>
            {t('outputs.stop')}
          </Button>
        ) : (
          <Button
            small
            variant="primary"
            icon="play"
            disabled={pending || !canStart(o.state) || !state.engineReady || !!state.shutdown}
            onClick={() => wrap(() => actions.outputStart(o.id))}
          >
            {t('outputs.start')}
          </Button>
        )}
      </div>
      <dl className="output__stats small">
        <div>
          <dt>{t('outputs.uptime')}</dt>
          <dd className="mono">{o.state === 'Streaming' || o.state === 'Reconnecting' ? formatDuration(o.uptimeS) : '--:--:--'}</dd>
        </div>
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
        <div className="output__encoder">
          <dt>{t('outputs.encoder')}</dt>
          <dd className="mono">
            {o.videoEncoder ? (
              <>
                {o.videoEncoder} ({o.videoShared ? t('outputs.shared') : t('outputs.own')}
                {o.audioShared ? `, ${t('outputs.audioShared')}` : ''})
              </>
            ) : (
              '-'
            )}
          </dd>
        </div>
      </dl>
      <div className="output__actions">
        {!hasKey && <Badge tone="warn">{t('outputs.noKey')}</Badge>}
        {!inStartAll && <Badge>{t('outputs.excluded')}</Badge>}
        <span className="grow" />
        <Button small icon="edit" onClick={() => openConfig('streamPreset', o.id)}>
          {t('outputs.edit')}
        </Button>
        <Button
          small
          disabled={!idle || !profile || !!state.shutdown}
          onClick={() =>
            profile &&
            void run('config.update', { kind: 'profile', id: profile.id, data: { outputs: profile.outputs.filter((x) => x.streamPresetId !== o.id) } })
          }
        >
          {t('outputs.removeFromProfile')}
        </Button>
      </div>
      {o.lastError && (
        <div className="output__error small">
          {t('outputs.lastError')}: {o.lastError}
        </div>
      )}
    </article>
  );
}

export function OutputPanel() {
  const { state, bridge, openConfig } = useApp();
  const t = useT();
  const cfg = state.config;
  const profile = cfg?.items.profile.find((p) => p.id === cfg.activeProfileId) as ProfileDoc | undefined;
  // Cards follow the profile's order (the engine lists outputs by id).
  const rank = (id: string) => {
    const i = profile?.outputs.findIndex((o) => o.streamPresetId === id) ?? -1;
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const ordered = [...state.outputOrder].sort((a, b) => rank(a) - rank(b));
  const add = () =>
    bridge
      .request<{ id: string }>('config.create', { kind: 'streamPreset', addToProfileId: profile?.id ?? '' })
      .then((r) => openConfig('streamPreset', r.id))
      .catch(() => openConfig('streamPreset'));
  return (
    <Panel
      title={t('outputs.title')}
      className="area-outputs"
      actions={<span className="small muted">{profile ? `${t('profile.label')}: ${configName(cfg, 'profile', profile.id)}` : ''}</span>}
    >
      <div className="outputs">
        {ordered.map((id) => (
          <OutputCard key={id} o={state.outputs[id]} profile={profile} />
        ))}
        {state.outputOrder.length === 0 && <p className="small muted">{t('outputs.none')}</p>}
        <Button small icon="plus" disabled={!profile || !!state.shutdown} onClick={() => void add()}>
          {t('outputs.add')}
        </Button>
      </div>
      <p className="small muted outputs__note">{t('outputs.stoppingHint')}</p>
    </Panel>
  );
}
