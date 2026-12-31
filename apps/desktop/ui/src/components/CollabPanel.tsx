import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Track } from 'livekit-client';
import { useApp } from '../app/context';
import { collabController, isCollabName, isDesktopSound, isSeatName, type CollabController, type Feed, type Guest } from '../app/collab';
import { useOcclusion } from '../app/occlusion';
import { useT, type MessageKey } from '../i18n';
import { ko } from '../i18n/ko';
import { Button } from './ui/Button';
import { AccessReport, AccessSettings } from './CollabAccess';

function Picture({ track }: { track: Track }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = ref.current!;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [track]);
  return <video ref={ref} className="collab-thumb" autoPlay playsInline muted />;
}
function Sound({ track }: { track: Track }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const element = ref.current!;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [track]);
  return <audio ref={ref} autoPlay />;
}

/** Where the server runs. Local is the default and needs nothing typed. */
function ServerSettings({ controller }: { controller: CollabController }) {
  const t = useT();
  const { config } = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [url, setUrl] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [lk, setLk] = useState<{ url: string | null; key: string; secret: string }>({ url: null, key: '', secret: '' });
  if (!config) return null;
  const field = (id: string, label: MessageKey, value: string, change: (v: string) => void, secret = false, saved = false) => (
    <label className="small">
      {t(label)}
      <input className="ui-input" data-testid={id} type={secret ? 'password' : 'text'} autoComplete="off" placeholder={saved ? t('collab.server.keySaved') : ''} value={value} onChange={(e) => change(e.target.value)} />
    </label>
  );
  const save = () => {
    const change: Record<string, string> =
      config.mode === 'remote'
        ? { serverUrl: url ?? config.serverUrl, ...(key.trim() ? { hostKey: key.trim() } : {}) }
        : { livekitUrl: (lk.url ?? config.livekitUrl).trim(), ...(lk.key.trim() ? { livekitKey: lk.key.trim() } : {}), ...(lk.secret.trim() ? { livekitSecret: lk.secret.trim() } : {}) };
    void controller.saveServer(change).then((ok) => {
      if (!ok) return;
      setKey('');
      setLk({ url: null, key: '', secret: '' });
    });
  };
  return (
    <details>
      <summary className="small">
        {t('collab.server')}: {t(config.mode === 'local' ? 'collab.server.local' : 'collab.server.remote')}
      </summary>
      <label className="small">
        {t('collab.server.mode')}
        <select className="ui-input" data-testid="collab-mode" value={config.mode} onChange={(e) => void controller.saveServer({ mode: e.target.value })}>
          <option value="local">{t('collab.server.local')}</option>
          <option value="remote">{t('collab.server.remote')}</option>
        </select>
      </label>
      {config.mode === 'remote' ? (
        <>
          {field('collab-url', 'collab.server.url', url ?? config.serverUrl, setUrl)}
          {field('collab-key', 'collab.server.key', key, setKey, true, config.hasKey)}
          <p className="small muted">{t('collab.server.remoteHint')}</p>
        </>
      ) : (
        <>
          <p className="small muted">{t('collab.server.localHint')}</p>
          {!config.bundled && <p className="small output__error">{t('collab.error.collab_no_bundle')}</p>}
          {field('collab-livekit-url', 'collab.livekit.url', lk.url ?? config.livekitUrl, (v) => setLk({ ...lk, url: v }))}
          {field('collab-livekit-key', 'collab.livekit.key', lk.key, (v) => setLk({ ...lk, key: v }), true, config.hasLivekitKey)}
          {field('collab-livekit-secret', 'collab.livekit.secret', lk.secret, (v) => setLk({ ...lk, secret: v }), true, config.hasLivekitKey)}
          <p className="small muted">{t('collab.livekit.hint')}</p>
        </>
      )}
      <Button small data-testid="collab-save" onClick={save}>
        {t('collab.server.save')}
      </Button>
      {config.mode === 'local' && <AccessSettings controller={controller} />}
    </details>
  );
}

/** Which picture and sounds go into the call (host and participant alike). */
function SendChoice({ controller }: { controller: CollabController }) {
  const t = useT();
  const { bridge, state } = useApp();
  const { settings } = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [sources, setSources] = useState<{ id: string; name: string; type: string; isScene: boolean; hasAudio: boolean }[]>([]);
  useEffect(() => {
    void bridge
      .request<{ sources: typeof sources }>('source.listAll')
      .then((r) => setSources(r.sources))
      .catch(() => undefined);
  }, [bridge, state.sources]);
  const guest = (name: string) => isCollabName(name);
  const sounds = (state.audio ?? []).filter((c) => !isDesktopSound(c.sourceType, c.role) && !guest(c.name));
  return (
    <>
      <label className="small">
        {t('collab.send.video')}
        <select className="ui-input" data-testid="collab-video" value={settings.videoId} onChange={(e) => controller.configure({ videoId: e.target.value })}>
          <option value="">{t('collab.send.video.none')}</option>
          <option value="program">{t('collab.send.video.program')}</option>
          {sources
            .filter((s) => !guest(s.name) && !/audio|wasapi/.test(s.type))
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
        </select>
      </label>
      <fieldset className="prop__group">
        <legend className="small">{t('collab.send.audio')}</legend>
        {sounds.map((c) => (
          <label key={c.id} className="collab-check small">
            <input
              type="checkbox"
              data-audio={c.id}
              checked={settings.audioIds.includes(c.id)}
              onChange={(e) => controller.configure({ audioIds: e.target.checked ? [...settings.audioIds, c.id] : settings.audioIds.filter((x) => x !== c.id) })}
            />
            {c.name}
          </label>
        ))}
        <p className="small muted">{t('collab.send.hint')}</p>
      </fieldset>
    </>
  );
}

function GuestRow({ controller, guest }: { controller: CollabController; guest: Guest }) {
  const t = useT();
  const { state, actions } = useApp();
  const collab = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const p = guest.participant;
  const channel = state.audio?.find((c) => c.id === guest.sourceId);
  const video = collab.videos[p.id];
  const quality = (collab.quality[p.id] ?? 'unknown') as 'excellent' | 'good' | 'poor' | 'lost' | 'unknown';
  const external = (state.sources?.items ?? []).filter((i) => i.type === 'ffmpeg_source' && !isSeatName(i.name));
  return (
    <li className="collab-guest" data-guest={p.name}>
      <div className="collab-row">
        {video && <Picture track={video} />}
        <div className="grow">
          <div className="collab-name">
            {guest.seat}. {p.name} <span className="small muted">{t(`collab.kind.${p.kind}`)}</span>
          </div>
          <div className="small" data-testid="collab-guest-state">
            {t(p.connected ? 'collab.state.connected' : 'collab.state.disconnected')}
            {p.connected && ` · ${t(`collab.quality.${quality}`)}`}
          </div>
          {guest.sourceId && (
            <div className="small muted" data-testid="collab-guest-feed">
              {t(guest.receiving ? 'collab.state.receiving' : 'collab.state.notReceiving')}
              {guest.receiving && guest.size && ` · ${guest.size}`}
            </div>
          )}
        </div>
        <Button small onClick={() => void controller.kick(p.id)}>
          {t('collab.kick')}
        </Button>
      </div>
      <label className="small">
        {t('collab.feed')}
        <select className="ui-input" value={guest.feed} onChange={(e) => void controller.chooseFeed(p.id, e.target.value as Feed)}>
          <option value="call">{t('collab.feed.call')}</option>
          {p.kind === 'external' && <option value="relay">{t('collab.feed.relay')}</option>}
          {external.map((i) => (
            <option key={i.sourceId} value={`source:${i.sourceId}`}>
              {i.name}
            </option>
          ))}
        </select>
      </label>
      {channel && (
        <div className="collab-row small">
          <label className="collab-check">
            <input type="checkbox" checked={channel.muted} onChange={() => void actions.audioSetMuted(channel.id, !channel.muted)} />
            {t('collab.mute')}
          </label>
          <input type="range" className="grow" min={0} max={1} step={0.01} aria-label={t('collab.volume')} value={Math.min(1, Math.cbrt(channel.volumeMul))} onChange={(e) => void actions.audioSetVolume(channel.id, Number(e.target.value) <= 0.001 ? -100 : 60 * Math.log10(Number(e.target.value)))} />
        </div>
      )}
    </li>
  );
}

/**
 * Co-broadcasting. It floats like the properties panel (the preview stays
 * visible), and closing it does not end the room or the call.
 */
export function CollabPanel({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { bridge, state } = useApp();
  const controller = collabController(bridge);
  const collab = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const ref = useRef<HTMLDivElement>(null);
  useOcclusion(ref, true);
  const [tab, setTab] = useState<'host' | 'join'>(collab.joined ? 'join' : 'host');
  const [roomName, setRoomName] = useState('');
  const [invite, setInvite] = useState('');
  const [copied, setCopied] = useState(false);
  const [srt, setSrt] = useState({ name: t('collab.srtName'), port: 9000, pass: '', latency: 200 });

  useEffect(() => {
    void controller.load();
  }, [controller]);

  const errorKey = `collab.error.${collab.error}` as MessageKey;
  const room = collab.room;
  const waiting = room?.participants.filter((p) => p.status === 'waiting') ?? [];
  const { settings } = collab;

  return (
    <div className="props-panel collab-panel" ref={ref} role="dialog" aria-label={t('collab.title')} data-testid="collab-panel">
      <div className="props-panel__title">{t('collab.title')}</div>
      <div className="props-panel__body">
        {!room && !collab.joined && (
          <div className="collab-row" role="tablist">
            {(['host', 'join'] as const).map((k) => (
              <Button key={k} small variant={tab === k ? 'primary' : 'default'} data-tab={k} onClick={() => setTab(k)}>
                {t(`collab.tab.${k}`)}
              </Button>
            ))}
          </div>
        )}

        {tab === 'host' && !room && (
          <>
            <ServerSettings controller={controller} />
            <p className="small muted" data-testid="collab-reach">{t(collab.config?.mode === 'remote' ? 'collab.reach.remote' : collab.config?.external?.enabled ? 'collab.reach.outside' : 'collab.reach.local')}</p>
            <label className="small">
              {t('collab.room.name')}
              <input className="ui-input" data-testid="collab-room-name" value={roomName} maxLength={40} onChange={(e) => setRoomName(e.target.value)} />
            </label>
            <label className="small">
              {t('collab.room.myName')}
              <input className="ui-input" value={settings.name} maxLength={40} onChange={(e) => controller.configure({ name: e.target.value })} />
            </label>
            <label className="small">
              {t('collab.room.max')}
              <input className="ui-input" data-testid="collab-max" type="number" min={2} max={16} value={settings.maxParticipants} onChange={(e) => controller.configure({ maxParticipants: Math.max(2, Math.min(16, Number(e.target.value) || 4)) })} />
            </label>
            <SendChoice controller={controller} />
            <Button variant="primary" data-testid="collab-create" disabled={!collab.hasKey || collab.starting} onClick={() => void controller.createRoom(roomName)}>
              {t(collab.starting ? 'collab.server.starting' : 'collab.room.create')}
            </Button>
          </>
        )}

        {room && (
          <>
            <strong>{room.name}</strong>
            {room.relayAvailable === false && <p className="small output__error" data-testid="collab-relay-off">{t('collab.relay.off')}</p>}
            <label className="small">
              {t('collab.invite')}
              <span className="collab-row">
                <input className="ui-input grow" data-testid="collab-invite" readOnly value={room.inviteUrl} onFocus={(e) => e.target.select()} />
                <Button
                  small
                  onClick={() => {
                    void navigator.clipboard.writeText(room.inviteUrl).then(() => setCopied(true));
                  }}
                >
                  {t(copied ? 'collab.invite.copied' : 'collab.invite.copy')}
                </Button>
                <Button
                  small
                  onClick={() => {
                    setCopied(false);
                    void controller.renewInvite();
                  }}
                >
                  {t('collab.invite.renew')}
                </Button>
              </span>
            </label>
            <AccessReport controller={controller} />
            <div className="collab-row small">
              <span className="grow" data-testid="collab-call">
                {t('collab.call')}: {t(`collab.call.${collab.call}`)}
              </span>
              {collab.call === 'off' && (
                <Button small onClick={() => void controller.startCall()}>
                  {t('collab.call.restart')}
                </Button>
              )}
            </div>

            {waiting.length > 0 && (
              <section>
                <h3 className="collab-head">{t('collab.waiting')}</h3>
                <ul className="list">
                  {waiting.map((p) => (
                    <li key={p.id} className="collab-row" data-waiting={p.name}>
                      <span className="grow">
                        {p.name} <span className="small muted">{t(`collab.kind.${p.kind}`)}</span>
                      </span>
                      <Button small variant="primary" data-testid="collab-approve" onClick={() => void controller.approve(p.id)}>
                        {t('collab.approve')}
                      </Button>
                      <Button small onClick={() => void controller.reject(p.id)}>
                        {t('collab.reject')}
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section>
              <h3 className="collab-head">
                {t('collab.guests')} ({collab.guests.length + 1}/{room.maxParticipants})
              </h3>
              {collab.guests.length === 0 && <p className="small muted">{t('collab.guests.none')}</p>}
              <ul className="list">
                {collab.guests.map((g) => (
                  <GuestRow key={g.participant.id} controller={controller} guest={g} />
                ))}
              </ul>
              <label className="collab-check small">
                <input type="checkbox" checked={settings.autoAdd} onChange={(e) => controller.configure({ autoAdd: e.target.checked })} />
                {t('collab.addSources')}
              </label>
              <div className="collab-row small">
                <span>{t('collab.layout')}</span>
                {(['grid', 'big', 'side'] as const).map((k) => (
                  <Button key={k} small data-layout={k} disabled={!state.video} onClick={() => void controller.arrange(k, state.video!)}>
                    {t(`collab.layout.${k}`)}
                  </Button>
                ))}
              </div>
            </section>

            <SendChoice controller={controller} />

            <details>
              <summary className="small">{t('collab.srt')}</summary>
              <p className="small muted">{t('collab.srt.hint')}</p>
              {(
                [
                  ['name', 'text'],
                  ['port', 'number'],
                  ['pass', 'password'],
                  ['latency', 'number'],
                ] as const
              ).map(([field, type]) => (
                <label key={field} className="small">
                  {t(`collab.srt.${field}`)}
                  <input className="ui-input" data-srt={field} type={type} autoComplete="off" value={srt[field]} onChange={(e) => setSrt({ ...srt, [field]: type === 'number' ? Number(e.target.value) : e.target.value })} />
                </label>
              ))}
              <Button small data-testid="collab-srt-add" disabled={!!srt.pass && (srt.pass.length < 10 || srt.pass.length > 79)} onClick={() => void controller.addDirectSrt(srt.name, srt.port, srt.pass, srt.latency)}>
                {t('collab.srt.add')}
              </Button>
            </details>
          </>
        )}

        {tab === 'join' && !room && (
          <>
            <p className="small muted">{t('collab.join.hint')}</p>
            {!collab.joined && (
              <>
                <label className="small">
                  {t('collab.join.link')}
                  <input className="ui-input" data-testid="collab-join-link" value={invite} onChange={(e) => setInvite(e.target.value)} />
                </label>
                <label className="small">
                  {t('collab.room.myName')}
                  <input className="ui-input" data-testid="collab-join-name" value={settings.name} maxLength={40} onChange={(e) => controller.configure({ name: e.target.value })} />
                </label>
              </>
            )}
            <SendChoice controller={controller} />
            {!collab.joined ? (
              <Button variant="primary" data-testid="collab-join" disabled={!invite || !settings.name} onClick={() => void controller.join(invite, settings.name)}>
                {t('collab.join.go')}
              </Button>
            ) : (
              <>
                <p data-testid="collab-joined">
                  {collab.joined.roomName} — {collab.joined.status === 'waiting' ? t('collab.join.waiting') : t(`collab.call.${collab.call}`)}
                </p>
                <div className="collab-grid">
                  {Object.entries(collab.videos).map(([id, track]) => (
                    <Picture key={id} track={track} />
                  ))}
                </div>
                <Button onClick={() => void controller.leave()}>{t('collab.join.leave')}</Button>
              </>
            )}
          </>
        )}
      </div>
      {collab.error && (
        <p className="small props-panel__error output__error" role="alert" data-testid="collab-error">
          {errorKey in ko ? t(errorKey) : collab.error}
        </p>
      )}
      <div className="props-panel__actions">
        {room && (
          <>
            <Button variant="danger" data-testid="collab-close-room" onClick={() => void controller.closeRoom()} title={t('collab.room.closeHint')}>
              {t('collab.room.close')}
            </Button>
          </>
        )}
        <span className="grow" />
        <Button onClick={onClose}>{t('common.close')}</Button>
      </div>
    </div>
  );
}

/** Sound of the call for a participant: it must keep playing with the panel closed. */
export function CollabSound() {
  const { bridge } = useApp();
  const controller = collabController(bridge);
  const { remoteAudio } = useSyncExternalStore(controller.subscribe, controller.snapshot);
  return (
    <>
      {remoteAudio.map((track) => (
        <Sound key={track.sid} track={track} />
      ))}
    </>
  );
}
