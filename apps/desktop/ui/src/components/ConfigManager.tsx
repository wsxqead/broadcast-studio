import { protocolOf } from '../app/videoFormat';
import { EncoderAdvanced, RateControlSelect, useEncoderProperties } from './EncoderOptions';
import { useMemo, useState, type ReactNode } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT, type MessageKey } from '../i18n';
import {
  AUDIO_TRACKS,
  CONFIG_KINDS,
  type AudioPresetDoc,
  type Command,
  type ConfigDoc,
  type ConfigKind,
  type ProfileDoc,
  type RecordingPresetDoc,
  type SceneCollectionDoc,
  type StreamPresetDoc,
  type VideoEncoding,
  type WorkspaceData,
} from '../protocol/types';
import { activeOutputCount } from '../state/store';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Tabs } from './ui/Tabs';
import { ServicePicker } from './ServicePicker';
import { FlextvAccount } from './FlextvAccount';
import { LinkedAccount } from './LinkedAccount';
import { accountLinkEnabled } from '../app/releaseScope';
import { YouTubeAccount } from './YouTubeAccount';
import { AutomationFields, RecordingFields, RecordingFolderField } from './RecordingSettings';
import { AudioPresetFields } from './AudioDeviceSettings';
import { PlatformSelect, PresetFindings } from './PlatformFields';
import { ProfileVideoFields, ResolutionFields } from './VideoSettings';

/**
 * Profiles & presets manager (Phase 5.1, docs/26). Every change goes to the
 * host as a command; the list re-renders from the host's config.changed
 * snapshot (the UI never edits files). Refusals (e.g. on air) come back as
 * translated reasons.
 */
type Draft = Record<string, unknown>;
// channels: global audio state the host saves itself (Phase 5.4), never sent back from a form.
const META_KEYS = new Set(['id', 'schema', 'version', 'createdAt', 'updatedAt', 'template', 'channels']);
type Msg = { level: 'info' | 'error'; text: string } | null;

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="cfg-field">
      <span className="cfg-field__label small muted">{label}</span>
      {children}
      {hint && <span className="small muted">{hint}</span>}
    </label>
  );
}

function NumberInput({ value, onChange, min, max }: { value: number; onChange: (v: number) => void; min: number; max: number }) {
  return <input type="number" value={value} min={min} max={max} onChange={(e) => onChange(Number(e.target.value))} />;
}

const AUDIO_KBPS = [96, 128, 160, 192, 256, 320] as const;

function EncodingFields({ draft, set }: { draft: { video: VideoEncoding; audio: { bitrateKbps: number } }; set: (d: Draft) => void }) {
  const t = useT();
  const [lock, setLock] = useState(true);
  const v = draft.video;
  const rc = v.rateControl ?? 'cbr';
  const encoderDesc = useEncoderProperties(v.encoder, rc, v.settings);
  const { state } = useApp();
  const registered = (state.capabilities?.videoEncoders ?? []).filter((e) => e.kind !== 'nvenc' && e.kind !== 'x264'); // HEVC/AV1 go out as Enhanced RTMP
  const video = (patch: Partial<VideoEncoding>) => set({ ...draft, video: { ...v, ...patch } });
  return (
    <>
      <Field label={t('cfg.encoder')}>
        <select value={v.encoder} onChange={(e) => video({ encoder: e.target.value as VideoEncoding['encoder'], rateControl: 'cbr', settings: {} })}>
          <option value="nvenc">NVIDIA NVENC H.264</option>
          <option value="x264">x264 (CPU)</option>
          {registered.map((e) => (
            <option key={e.kind} value={e.kind}>
              {e.name}
            </option>
          ))}
        </select>
        {/hevc|av1/.test(v.encoder) && <span className="small muted">{t('cfg.enhancedRtmpHint')}</span>}
      </Field>
      <div className="cfg-field">
        <span className="cfg-field__label small muted">{t('cfg.outputSize')}</span>
        <ResolutionFields id="dest" canvas={false} w={v.width} h={v.height} lock={lock} onLock={setLock} onChange={(width, height) => video({ width, height })} />
        <span className="small muted">{t('p13.video.destHint')}</span>
      </div>
      <Field label={t('p13.encoder.mode')} hint={t('p13.encoder.modeHint')}>
        <select value={v.encoderMode ?? 'shared'} data-testid="encoder-mode" onChange={(e) => video({ encoderMode: e.target.value as 'shared' | 'own' })}>
          <option value="shared">{t('p13.encoder.shared')}</option>
          <option value="own">{t('p13.encoder.own')}</option>
        </select>
      </Field>
      <Field label={t('cfg.scaleFilter')} hint={t('cfg.scaleFilterHint')}>
        <select data-testid="cfg-scale-filter" value={v.scaleFilter ?? 'bicubic'} onChange={(e) => video({ scaleFilter: e.target.value as 'bicubic' | 'bilinear' | 'lanczos' | 'area' })}>
          {(['bicubic', 'bilinear', 'lanczos', 'area'] as const).map((f) => (
            <option key={f} value={f}>
              {t(`cfg.scale.${f}`)}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t('cfg.fpsDivisor')}>
        <select value={v.fpsDivisor} onChange={(e) => video({ fpsDivisor: Number(e.target.value) })}>
          <option value={1}>{t('cfg.fpsFull')}</option>
          <option value={2}>{t('cfg.fpsHalf')}</option>
        </select>
      </Field>
      <Field label={t('rec.rateControl')} hint={t('enc.streamRateHint')}>
        <RateControlSelect value={rc} desc={encoderDesc} onChange={(rateControl) => video({ rateControl })} />
      </Field>
      {rc === 'cqp' || rc === 'cqvbr' ? (
        <Field label={t('rec.cqLevel')}>
          <NumberInput value={v.cqLevel ?? 23} min={1} max={51} onChange={(cqLevel) => video({ cqLevel })} />
        </Field>
      ) : (
        <Field label={t('cfg.bitrate')}>
          <NumberInput value={v.bitrateKbps} min={300} max={50000} onChange={(bitrateKbps) => video({ bitrateKbps })} />
        </Field>
      )}
      <Field label={t('cfg.keyint')}>
        <NumberInput value={v.keyintSec} min={1} max={10} onChange={(keyintSec) => video({ keyintSec })} />
      </Field>
      <EncoderAdvanced desc={encoderDesc} settings={v.settings} onChange={(settings) => video({ settings })} />
      <Field label={t('cfg.audioBitrate')}>
        <select value={draft.audio.bitrateKbps} onChange={(e) => set({ ...draft, audio: { bitrateKbps: Number(e.target.value) } })}>
          {AUDIO_KBPS.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>
      </Field>
    </>
  );
}

export function ConfigManager({
  initial,
  onClose,
  onWorkspace,
}: {
  initial?: { kind: ConfigKind; id?: string };
  onClose: () => void;
  /** Another workspace became active (Phase 5.5): the UI applies its layout. */
  onWorkspace?: (w: WorkspaceData) => void;
}) {
  const { bridge, state } = useApp();
  const t = useT();
  const lang = useLang();
  const cfg = state.config;
  const [kind, setKind] = useState<ConfigKind>(initial?.kind ?? 'profile');
  const [selected, setSelected] = useState<string | undefined>(initial?.id);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [msg, setMsg] = useState<Msg>(null);
  const [busy, setBusy] = useState(false);
  const recordingOn = state.recording !== null && state.recording.state !== 'Idle' && state.recording.state !== 'Failed';
  const live = activeOutputCount(state) > 0 || recordingOn;

  const items = useMemo(() => [...(cfg?.items[kind] ?? [])].sort((a, b) => a.name.localeCompare(b.name)), [cfg, kind]);
  const current = items.find((i) => i.id === selected) ?? items[0];
  const doc = draft ?? (current as unknown as Draft | undefined);
  const readOnly = !!current && !!cfg?.readOnly.some((r) => r.kind === kind && r.id === current.id);
  const hasKey = (id: string) => !!cfg?.secrets.some((s) => s.id === id);
  // Bound to the channel it was typed for: it is never saved to another, however the selection changed.
  const [typed, setTyped] = useState({ id: '', value: '' });
  const passwordInput = typed.id === current?.id ? typed.value : '';
  const setPasswordInput = (value: string) => setTyped({ id: current?.id ?? '', value });

  const call = async <T,>(cmd: Command, params: Record<string, unknown>, ok?: MessageKey, timeoutMs = 15000) => {
    setBusy(true);
    try {
      const r = await bridge.request<T>(cmd, params, timeoutMs);
      if (ok) setMsg({ level: 'info', text: t(ok) });
      return r;
    } catch (e) {
      setMsg({ level: 'error', text: describeError(lang, e) });
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  const select = (id: string | undefined) => {
    setSelected(id);
    setDraft(null);
    setRenaming(null);
    setConfirmDelete(false);
    setKeyInput('');
    setPasswordInput('');
  };
  const set = (d: Draft) => setDraft(d);

  const save = async () => {
    if (!current || !draft) return;
    // Only editable fields go to the host (it validates them again).
    const data = Object.fromEntries(Object.entries(draft).filter(([k]) => !META_KEYS.has(k)));
    if ((await call('config.update', { kind, id: current.id, data }, 'cfg.saved')) !== undefined) setDraft(null);
  };

  const form = (): ReactNode => {
    if (!doc || !current) return <p className="muted">{t('cfg.empty')}</p>;
    if (kind === 'profile') {
      const p = doc as unknown as ProfileDoc;
      const included = new Map(p.outputs.map((o) => [o.streamPresetId, o.enabled]));
      const setOutputs = (outputs: ProfileDoc['outputs']) => set({ ...doc, outputs });
      return (
        <>
          <h4>{t('cfg.video')}</h4>
          <ProfileVideoFields video={p.video} locked={live} set={(video) => set({ ...doc, video })} />
          {(
            [
              ['sceneCollectionId', 'sceneCollection', 'cfg.sceneCollection'],
              ['recordingPresetId', 'recordingPreset', 'cfg.recordingPreset'],
              ['audioPresetId', 'audioPreset', 'cfg.audioPreset'],
            ] as const
          ).map(([key, k, label]) => (
            <Field key={key} label={t(label)}>
              <select value={p[key]} onChange={(e) => set({ ...doc, [key]: e.target.value })}>
                {(cfg?.items[k] ?? []).map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
            </Field>
          ))}
          <h4>{t('cfg.outputs')}</h4>
          <table className="cfg-table small">
            <tbody>
              {(cfg?.items.streamPreset ?? []).map((sp) => (
                <tr key={sp.id}>
                  <td>
                    <label>
                      <input
                        type="checkbox"
                        checked={included.has(sp.id)}
                        onChange={(e) =>
                          setOutputs(e.target.checked ? [...p.outputs, { streamPresetId: sp.id, enabled: true }] : p.outputs.filter((o) => o.streamPresetId !== sp.id))
                        }
                      />{' '}
                      {sp.name}
                    </label>
                  </td>
                  <td>
                    {included.has(sp.id) && (
                      <label>
                        <input
                          type="checkbox"
                          checked={included.get(sp.id)}
                          onChange={(e) => setOutputs(p.outputs.map((o) => (o.streamPresetId === sp.id ? { ...o, enabled: e.target.checked } : o)))}
                        />{' '}
                        {t('cfg.startAll')}
                      </label>
                    )}
                  </td>
                  <td>{!hasKey(sp.id) && <Badge tone="warn">{t('outputs.noKey')}</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      );
    }
    if (kind === 'streamPreset') {
      const s = doc as unknown as StreamPresetDoc;
      return (
        <>
          <Field label={t('cfg.platform')} hint={t('cfg.platformHint')}>
            <PlatformSelect adapter={s.service.adapter} onChange={(id) => set({ ...doc, service: { ...s.service, adapter: id } })} />
          </Field>
          <Field label={t('cfg.server')}>
            <input
              type="text"
              value={s.service.settings.server}
              spellCheck={false}
              data-testid="server-input"
              onChange={(e) => set({ ...doc, service: { ...s.service, settings: { ...s.service.settings, server: e.target.value } } })}
            />
          </Field>
          <Field label={t('service.pick')}>
            <ServicePicker
              onPick={(server) => set({ ...doc, service: { ...s.service, settings: { ...s.service.settings, server } } })}
              encoding={{ videoKbps: s.video.bitrateKbps, keyintSec: s.video.keyintSec, audioKbps: s.audio.bitrateKbps }}
              audioChoices={AUDIO_KBPS}
              onApply={(n) => set({ ...doc, video: { ...s.video, bitrateKbps: n.videoKbps, keyintSec: n.keyintSec }, audio: { ...s.audio, bitrateKbps: n.audioKbps } })}
            />
          </Field>
          {accountLinkEnabled() && s.service.adapter === 'youtube' && (
            <YouTubeAccount presetId={current.id} onServer={(server) => set({ ...doc, service: { ...s.service, settings: { ...s.service.settings, server } } })} />
          )}
          {accountLinkEnabled() && (s.service.adapter === 'chzzk' || s.service.adapter === 'soop') && (
            <LinkedAccount key={s.service.adapter} platform={s.service.adapter} presetId={current.id} onServer={(server) => set({ ...doc, service: { ...s.service, settings: { ...s.service.settings, server } } })} />
          )}
          {accountLinkEnabled() && s.service.adapter === 'flextv' && (
            <FlextvAccount presetId={current.id} onServer={(server) => set({ ...doc, service: { ...s.service, settings: { ...s.service.settings, server } } })} />
          )}
          <Field label={t('cfg.key')} hint={hasKey(current.id) ? t('cfg.keyStored') : t('cfg.keyMissing')}>
            <div className="cfg-row">
              <input
                type="password"
                autoComplete="off"
                value={keyInput}
                placeholder={t('cfg.keyPlaceholder')}
                onChange={(e) => setKeyInput(e.target.value)}
              />
              <Button
                small
                disabled={busy || !keyInput}
                onClick={() => {
                  const value = keyInput;
                  setKeyInput(''); // the key does not stay in the UI
                  void call('secret.set', { presetId: current.id, value }, 'cfg.keySaved');
                }}
              >
                {t('cfg.keySave')}
              </Button>
              <Button small disabled={busy || !hasKey(current.id)} onClick={() => void call('secret.clear', { presetId: current.id })}>
                {t('cfg.keyClear')}
              </Button>
            </div>
          </Field>
          <Field label={t('cfg.authUser')} hint={t('cfg.authHint')}>
            <input data-testid="cfg-auth-user" value={s.service.settings.username ?? ''} maxLength={128} autoComplete="off" onChange={(e) => set({ ...doc, service: { ...s.service, settings: { ...s.service.settings, username: e.target.value } } })} />
          </Field>
          <Field label={t('cfg.authPassword')}>
            <div className="cfg-row">
              <input type="password" data-testid="cfg-auth-password" autoComplete="off" value={passwordInput} placeholder={cfg?.passwords?.some((x) => x.id === current.id) ? t('cfg.authSaved') : ''} onChange={(e) => setPasswordInput(e.target.value)} />
              <Button
                small
                disabled={busy || !passwordInput}
                onClick={() => {
                  const value = passwordInput;
                  setPasswordInput(''); // the password does not stay in the UI
                  void call('secret.set', { presetId: current.id, value, kind: 'password' }, 'cfg.keySaved');
                }}
              >
                {t('cfg.keySave')}
              </Button>
              <Button small disabled={busy || !cfg?.passwords?.some((x) => x.id === current.id)} onClick={() => void call('secret.clear', { presetId: current.id, kind: 'password' })}>
                {t('cfg.keyClear')}
              </Button>
            </div>
          </Field>
          <EncodingFields draft={s} set={set} />
          <PresetFindings presetId={current.id} draft={draft} refreshKey={`${hasKey(current.id)}`} />
          <Field label={t('cfg.audioTrack')} hint={t('cfg.audioTrackHint')}>
            <select value={s.audio.track ?? 1} onChange={(e) => set({ ...doc, audio: { ...s.audio, track: Number(e.target.value) } })}>
              {AUDIO_TRACKS.map((n) => (
                <option key={n} value={n}>
                  {t('audio.adv.track', { n })}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('cfg.canvas')} hint={t('cfg.canvasHint')}>
            <select
              data-testid="cfg-canvas"
              value={s.video.canvas ?? 'main'}
              onChange={(e) => {
                const canvas = e.target.value as 'main' | 'vertical';
                const { width, height } = s.video;
                const turn = (canvas === 'vertical') !== height > width;
                set({ ...doc, video: { ...s.video, canvas, ...(turn ? { width: height, height: width } : {}) } });
              }}
            >
              <option value="main">{t('cfg.canvasMain')}</option>
              <option value="vertical">{t('cfg.canvasVertical')}</option>
            </select>
          </Field>
          {s.video.canvas === 'vertical' && (
            <div className="cfg-row">
              <Field label={t('cfg.verticalFit')}>
                <select data-testid="cfg-vertical-fit" value={s.video.verticalFit ?? 'fill'} onChange={(e) => set({ ...doc, video: { ...s.video, verticalFit: e.target.value as 'fill' | 'fit' } })}>
                  <option value="fill">{t('cfg.verticalFill')}</option>
                  <option value="fit">{t('cfg.verticalContain')}</option>
                </select>
              </Field>
              {s.video.verticalFit !== 'fit' && (
                <Field label={t('cfg.verticalPosition')}>
                  <NumberInput value={s.video.verticalPosition ?? 50} min={0} max={100} onChange={(verticalPosition) => set({ ...doc, video: { ...s.video, verticalPosition } })} />
                </Field>
              )}
            </div>
          )}
          <Field label={t('cfg.dynamicBitrate')} hint={t('cfg.dynamicBitrateHint')}>
            <input
              type="checkbox"
              data-testid="cfg-dynamic-bitrate"
              disabled={s.video.encoderMode !== 'own'}
              checked={s.video.encoderMode === 'own' && !!s.network?.dynamicBitrate}
              onChange={(e) => set({ ...doc, network: { ...s.network, dynamicBitrate: e.target.checked } })}
            />
          </Field>
          {protocolOf(s.service.settings.server) === 'rtmp' && ['custom-rtmp', 'twitch', ''].includes(s.service.adapter ?? '') && (
            <Field label={t('cfg.vodTrack')} hint={t('cfg.vodTrackHint')}>
              <select data-testid="cfg-vod-track" value={s.audio.vodTrack ?? 0} onChange={(e) => set({ ...doc, audio: { ...s.audio, vodTrack: Number(e.target.value) } })}>
                <option value={0}>{t('cfg.vodOff')}</option>
                {[1, 2, 3, 4, 5, 6]
                  .filter((n) => n !== (s.audio.track ?? 1))
                  .map((n) => (
                    <option key={n} value={n}>
                      {t('audio.adv.track', { n })}
                    </option>
                  ))}
              </select>
            </Field>
          )}
          {protocolOf(s.service.settings.server) === 'whip' && (
            <Field label={t('cfg.simulcast')} hint={t('cfg.simulcastHint')}>
              <select data-testid="cfg-simulcast" value={s.video.simulcastLayers ?? 1} onChange={(e) => set({ ...doc, video: { ...s.video, simulcastLayers: Number(e.target.value) } })}>
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 ? t('cfg.vodOff') : n}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label={t('cfg.ipFamily')}>
            <select data-testid="cfg-ip-family" value={s.network?.ipFamily ?? ''} onChange={(e) => set({ ...doc, network: { ...s.network, ipFamily: e.target.value as '' | 'IPv4' | 'IPv6' } })}>
              <option value="">{t('cfg.ipAny')}</option>
              <option value="IPv4">IPv4</option>
              <option value="IPv6">IPv6</option>
            </select>
          </Field>
          <Field label={t('cfg.bindIp')} hint={t('cfg.bindIpHint')}>
            <input data-testid="cfg-bind-ip" value={s.network?.bindIp ?? ''} maxLength={45} onChange={(e) => set({ ...doc, network: { ...s.network, bindIp: e.target.value } })} />
          </Field>
          <Field label={t('cfg.lowLatency')} hint={t('cfg.lowLatencyHint')}>
            <input type="checkbox" data-testid="cfg-low-latency" checked={!!s.network?.lowLatency} onChange={(e) => set({ ...doc, network: { ...s.network, lowLatency: e.target.checked } })} />
          </Field>
          <Field label={t('cfg.reconnect')}>
            <input type="checkbox" checked={s.reconnect.enabled} onChange={(e) => set({ ...doc, reconnect: { ...s.reconnect, enabled: e.target.checked } })} />
          </Field>
          <div className="cfg-row">
            <Field label={t('cfg.retryDelay')}>
              <NumberInput value={s.reconnect.retryDelaySec} min={1} max={30} onChange={(retryDelaySec) => set({ ...doc, reconnect: { ...s.reconnect, retryDelaySec } })} />
            </Field>
            <Field label={t('cfg.maxRetries')}>
              <NumberInput value={s.reconnect.maxRetries} min={0} max={100} onChange={(maxRetries) => set({ ...doc, reconnect: { ...s.reconnect, maxRetries } })} />
            </Field>
          </div>
          <div className="cfg-row">
            <Field label={t('cfg.delaySec')} hint={t('cfg.delayHint')}>
              <NumberInput value={s.delay?.sec ?? 0} min={0} max={1800} onChange={(sec) => set({ ...doc, delay: { preserve: s.delay?.preserve ?? true, sec } })} />
            </Field>
            <Field label={t('cfg.delayPreserve')}>
              <input
                type="checkbox"
                checked={s.delay?.preserve ?? true}
                onChange={(e) => set({ ...doc, delay: { sec: s.delay?.sec ?? 0, preserve: e.target.checked } })}
              />
            </Field>
          </div>
        </>
      );
    }
    if (kind === 'recordingPreset') {
      const r = doc as unknown as RecordingPresetDoc;
      const active = (cfg?.items.profile.find((p) => p.id === cfg.activeProfileId) as ProfileDoc | undefined)?.recordingPresetId === current.id;
      return (
        <>
          <RecordingFolderField recordingOn={recordingOn} />
          <AutomationFields />
          <RecordingFields
            doc={r}
            set={(d) => set(d as unknown as Draft)}
            streamPresets={(cfg?.items.streamPreset ?? []) as StreamPresetDoc[]}
            encoders={state.capabilities?.videoEncoders}
            locked={active && recordingOn}
          />
        </>
      );
    }
    if (kind === 'audioPreset') {
      const a = doc as unknown as AudioPresetDoc;
      return <AudioPresetFields doc={a} set={(d) => set(d as unknown as Draft)} />;
    }
    if (kind === 'sceneCollection') {
      const sc = doc as unknown as SceneCollectionDoc;
      return (
        <>
          <p className="small">{t('cfg.scenes', { n: sc.scenes?.length ?? 0, m: sc.sources?.length ?? 0 })}</p>
          <ul className="small">
            {(sc.scenes ?? []).map((s) => (
              <li key={s.id}>{s.name}</li>
            ))}
          </ul>
          <p className="small muted">{t('cfg.scenesLater')}</p>
        </>
      );
    }
    // Phase 5.5: workspaces (layout + browser docks); one is active.
    return (
      <>
        <p className="small muted">{t('cfg.workspaceHint')}</p>
        {current && current.id !== cfg?.activeWorkspaceId && (
          <div className="cfg-actions">
            <Button
              small
              variant="primary"
              disabled={busy}
              onClick={() =>
                void call<WorkspaceData>('workspace.switch', { id: current.id }, 'cfg.workspaceSwitched').then((w) => w && onWorkspace?.(w))
              }
            >
              {t('cfg.workspaceUse')}
            </Button>
          </div>
        )}
      </>
    );
  };

  const editable = kind === 'profile' || kind === 'streamPreset' || kind === 'recordingPreset' || kind === 'audioPreset';
  const activeProfile = cfg?.items.profile.find((p) => p.id === cfg.activeProfileId) as ProfileDoc | undefined;
  const isActive = (i: ConfigDoc) => (kind === 'sceneCollection' && i.id === activeProfile?.sceneCollectionId) || (kind === 'profile' && i.id === cfg?.activeProfileId) || (kind === 'workspace' && i.id === cfg?.activeWorkspaceId);

  return (
    <Dialog
      className="ui-dialog--wide"
      title={t('cfg.title')}
      actions={
        <>
          <span className="grow small muted cfg-msg" data-level={msg?.level}>
            {msg?.text ?? (live ? t('cfg.liveHint') : '')}
          </span>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </>
      }
    >
      <div className="cfg" data-testid="config-manager">
        <Tabs
          idBase="cfg"
          label={t('cfg.title')}
          items={CONFIG_KINDS.map((k) => ({ id: k, label: t(`cfg.kind.${k}` as MessageKey) }))}
          value={kind}
          onChange={(k) => {
            setKind(k as typeof kind);
            select(undefined);
            setMsg(null);
          }}
        />
        <div className="cfg-body">
          <div className="cfg-list">
            <ul className="list">
              {items.map((i) => (
                <li key={i.id}>
                  <button type="button" className={`list__item${i.id === current?.id ? ' list__item--selected' : ''}`} onClick={() => select(i.id)}>
                    {i.name}{' '}
                    {isActive(i) && <Badge tone="ok">{t('cfg.active')}</Badge>}{' '}
                    {kind === 'streamPreset' && !hasKey(i.id) && <Badge tone="warn">{t('outputs.noKey')}</Badge>}
                  </button>
                </li>
              ))}
            </ul>
            <div className="cfg-actions">
              {kind !== 'workspace' && (
                <Button small disabled={busy} onClick={() => void call<{ id: string }>('config.create', { kind }).then((r) => r && select(r.id))}>
                  {t('cfg.new')}
                </Button>
              )}
              <Button small disabled={busy || !current} onClick={() => current && void call<{ id: string }>('config.duplicate', { kind, id: current.id }).then((r) => r && select(r.id))}>
                {t('cfg.duplicate')}
              </Button>
              <Button small disabled={busy || !current || readOnly} onClick={() => setRenaming(current?.name ?? '')}>
                {t('cfg.rename')}
              </Button>
              <Button small variant="danger" disabled={busy || !current} onClick={() => setConfirmDelete(true)}>
                {t('cfg.delete')}
              </Button>
            </div>
            {kind === 'sceneCollection' && (
              <div className="cfg-actions">
                <Button small disabled={busy || !current} onClick={() => current && void call<{ file: string }>('config.export', { collectionId: current.id }, undefined, 600000).then((r) => r && setMsg({ level: 'info', text: t('cfg.exported', { file: r.file }) }))}>
                  {t('cfg.export')}
                </Button>
                <Button small disabled={busy} onClick={() => void call<{ file: string; collectionId?: string; profileId?: string }>('config.import', {}, undefined, 600000).then((r) => { if (!r) return; if (r.collectionId) { select(r.collectionId); setMsg({ level: 'info', text: t('cfg.collectionImported', { file: r.file }) }); } else setMsg({ level: 'info', text: t('cfg.imported', { file: r.file }) }); })}>
                  {t('cfg.import')}
                </Button>
              </div>
            )}
            {kind === 'profile' && (
              <div className="cfg-actions">
                <Button small disabled={busy || !current} onClick={() => current && void call<{ file: string }>('config.export', { profileId: current.id }, undefined, 600000).then((r) => r && setMsg({ level: 'info', text: t('cfg.exported', { file: r.file }) }))}>
                  {t('cfg.export')}
                </Button>
                <Button small disabled={busy} onClick={() => void call<{ file: string; profileId: string }>('config.import', {}, undefined, 600000).then((r) => { if (r) { select(r.profileId); setMsg({ level: 'info', text: t('cfg.imported', { file: r.file }) }); } })}>
                  {t('cfg.import')}
                </Button>
              </div>
            )}
            {cfg?.settingsDir && (
              <p className="small muted cfg-dir" title={cfg.settingsDir}>
                {t('cfg.settingsDir')}: {cfg.settingsDir}
              </p>
            )}
          </div>
          <div className="cfg-form">
            {current && (
              <div className="cfg-head">
                {renaming !== null ? (
                  <div className="cfg-row">
                    <input type="text" value={renaming} autoFocus onChange={(e) => setRenaming(e.target.value)} />
                    <Button small variant="primary" disabled={busy} onClick={() => void call('config.rename', { kind, id: current.id, name: renaming }).then((r) => r !== undefined && setRenaming(null))}>
                      {t('cfg.save')}
                    </Button>
                    <Button small onClick={() => setRenaming(null)}>
                      {t('close.cancel')}
                    </Button>
                  </div>
                ) : (
                  <strong>{current.name}</strong>
                )}
                {current.template === 'dev-local' && <Badge tone="info">{t('cfg.template')}</Badge>}
                {readOnly && <Badge tone="warn">{t('cfg.readOnly')}</Badge>}
                {kind === 'sceneCollection' && activeProfile && current.id !== activeProfile.sceneCollectionId && (
                  <Button small variant="primary" disabled={busy || live} title={live ? t('reason.on_air') : undefined} onClick={() => void call('config.update', { kind: 'profile', id: activeProfile.id, data: { sceneCollectionId: current.id } }, 'cfg.collectionApplied', 30000)} data-testid="cfg-use-collection">
                    {t('cfg.useCollection')}
                  </Button>
                )}
                {kind === 'profile' && current.id !== cfg?.activeProfileId && (
                  <Button small variant="primary" disabled={busy || live} title={live ? t('reason.on_air') : undefined} onClick={() => void call('profile.apply', { id: current.id }, 'cfg.applied', 30000)}>
                    {t('cfg.apply')}
                  </Button>
                )}
              </div>
            )}
            {confirmDelete && current && (
              <div className="cfg-confirm">
                <span>{t('cfg.deleteConfirm', { name: current.name })}</span>
                <Button small variant="danger" disabled={busy} onClick={() => void call('config.delete', { kind, id: current.id }).then((r) => { setConfirmDelete(false); if (r !== undefined) select(undefined); })}>
                  {t('cfg.delete')}
                </Button>
                <Button small onClick={() => setConfirmDelete(false)}>
                  {t('close.cancel')}
                </Button>
              </div>
            )}
            <fieldset className="cfg-fields" disabled={readOnly || busy}>
              {form()}
            </fieldset>
            {editable && current && (
              <div className="cfg-actions">
                <Button variant="primary" disabled={!draft || busy || readOnly} onClick={() => void save()}>
                  {t('cfg.save')}
                </Button>
                <Button disabled={!draft || busy} onClick={() => setDraft(null)}>
                  {t('cfg.revert')}
                </Button>
              </div>
            )}
          </div>
        </div>
        {(cfg?.recovered ?? []).length > 0 && (
          <ul className="small cfg-recovered">
            {cfg?.recovered.map((r) => (
              <li key={r.file + r.action}>{t('cfg.recovered', { file: r.file, action: r.action })}</li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

/** Name of an item for display elsewhere (output cards, top bar). */
export function configName(cfg: { items: Record<ConfigKind, ConfigDoc[]> } | null, kind: ConfigKind, id: string): string {
  return cfg?.items[kind].find((i) => i.id === id)?.name ?? '';
}
