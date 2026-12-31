import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import {
  AUDIO_KBPS,
  PURPOSES,
  defaultFps,
  defaultSize,
  headroomKbps,
  platformWarnings,
  readHardwareHints,
  recommendBitrate,
  recommendEncoder,
  uploadEstimateKbps,
  type Purpose,
  type Shape,
} from '../app/onboarding';
import { orientation } from '../app/resolution';
import { useLang, useT, type MessageKey, platformText } from '../i18n';
import type { AudioDevices, AudioPresetDoc, ProfileDoc, SourceType, VideoEncoderKind } from '../protocol/types';
import { broadcastSummary } from '../state/store';
import { PlatformMark } from './PlatformMark';
import { usePlatforms } from './PlatformFields';
import { deviceOptions } from './AudioDeviceSettings';
import { effectiveFps, formatFps } from '../app/videoFormat';
import { FpsField, ResolutionFields } from './VideoSettings';
import { BandwidthTrial } from './BandwidthTrial';
import { EncoderTrial } from './EncoderTrial';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';

type Step = 'goal' | 'shape' | 'hardware' | 'quality' | 'audio' | 'scene' | 'review';
const STEPS: readonly Step[] = ['goal', 'shape', 'hardware', 'quality', 'audio', 'scene', 'review'];
type SceneKind = 'empty' | 'display' | 'camera';

/** Values the "add channel" dialog starts with after the wizard (kept in localStorage: UI preference, no key, no address). */
export interface ChannelDefaults {
  platformId?: string;
  encoder?: VideoEncoderKind;
  bitrateKbps?: number;
}

/**
 * First-run broadcast setup wizard (Phase 14). It only asks and recommends:
 * nothing is captured, no camera or microphone is opened and nothing is sent
 * while it runs. On "Apply" it writes the checked sections of the review step
 * (profile video, audio devices, one starter source) with the normal config
 * commands; the stream key and server address are entered later in the
 * "add channel" dialog. Recommendations are estimates from the settings (see
 * app/onboarding.ts), not measurements.
 */
export function SetupWizard({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (r: { channel: ChannelDefaults | null; openChannel: boolean }) => void;
}) {
  const { bridge, state, editSource } = useApp();
  const t = useT();
  const lang = useLang();
  const platforms = usePlatforms();
  const cfg = state.config;
  const profile = cfg?.items.profile.find((p) => p.id === cfg.activeProfileId) as ProfileDoc | undefined;
  const live = broadcastSummary(state).active > 0 || (!!state.recording && state.recording.state !== 'Idle' && state.recording.state !== 'Failed');
  const hw = useMemo(() => recommendEncoder(state.capabilities?.videoEncoders), [state.capabilities]);
  const hints = useMemo(() => readHardwareHints(), []);
  const [picked, setPicked] = useState<VideoEncoderKind | null>(null); // the encoder taken over from a trial
  const encoder: VideoEncoderKind = picked ?? hw.encoder;

  const [step, setStep] = useState<Step>('goal');
  const [purpose, setPurpose] = useState<Purpose>('game');
  const [platformId, setPlatformId] = useState('');
  const [shape, setShape] = useState<Shape>('landscape');
  const [size, setSize] = useState<[number, number]>(() => defaultSize('landscape', hw.hardware));
  const [lock, setLock] = useState(true);
  const [fps, setFps] = useState(() => defaultFps('game', hw.hardware));
  const [fpsDen, setFpsDen] = useState(1);
  const rate = effectiveFps(fps, fpsDen);
  const [bitrate, setBitrate] = useState<number | null>(null); // null = follow the recommendation
  const [desktopOn, setDesktopOn] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [desktopDev, setDesktopDev] = useState('default');
  const [micDev, setMicDev] = useState('default');
  const [devices, setDevices] = useState<AudioDevices | null>(null);
  const [sceneKind, setSceneKind] = useState<SceneKind>('empty');
  const [apply, setApply] = useState({ video: true, audio: true, scene: true });
  const [openChannel, setOpenChannel] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Device names are only listed (read from Windows); no device is opened here.
  useEffect(() => {
    if (step !== 'audio' || devices) return;
    void bridge
      .request<AudioDevices>('audio.devices')
      .then(setDevices)
      .catch(() => setDevices(null));
  }, [step, devices, bridge]);

  const platform = platforms.find((p) => p.id === platformId);
  const [w, h] = size;
  const recommended = recommendBitrate(w, h, rate);
  const kbps = bitrate ?? recommended;
  // short side = the "p" class (1080p is 1080x1920 as well)
  const warnings = platformWarnings(platform, Math.min(w, h), rate);
  const channelsNow = profile?.outputs.length ?? 0;
  const estimate = uploadEstimateKbps(kbps, 1);
  const estimateNow = uploadEstimateKbps(kbps, Math.max(1, channelsNow + 1));

  const pickShape = (s: Shape) => {
    setShape(s);
    if (s !== 'custom') setSize(defaultSize(s, hw.hardware));
  };
  const idx = STEPS.indexOf(step);
  const sizeOk = w >= 2 && h >= 2 && w % 2 === 0 && h % 2 === 0 && w <= 8192 && h <= 8192;

  const finish = async () => {
    if (!profile) return;
    setBusy(true);
    setError('');
    try {
      if (apply.video && !live) {
        await bridge.request('config.update', {
          kind: 'profile',
          id: profile.id,
          data: { video: { ...profile.video, baseWidth: w, baseHeight: h, outputWidth: 0, outputHeight: 0, fps, fpsDen, aspectLock: lock } },
        });
      }
      if (apply.audio) {
        const data: Partial<AudioPresetDoc> = { desktopDevice: desktopOn ? desktopDev : 'disabled', micDevice: micOn ? micDev : 'disabled' };
        await bridge.request('config.update', { kind: 'audioPreset', id: profile.audioPresetId, data });
      }
      if (apply.scene && sceneKind !== 'empty') {
        const sceneId = state.sources?.sceneId;
        const types = await bridge.request<{ types: SourceType[] }>('source.types');
        const type = types.types.find((x) => x.category === (sceneKind === 'display' ? 'display' : 'camera') && x.available && !x.deferred);
        if (sceneId && type) {
          const r = await bridge.request<{ sourceId: string; itemId: number }>('source.create', {
            sceneId,
            type: type.id,
            name: t(sceneKind === 'display' ? 'p14.scene.displayName' : 'p14.scene.cameraName'),
          });
          // A camera is only opened after the user picked a device in its properties.
          if (sceneKind === 'camera') editSource(r.sourceId, { sceneId, itemId: r.itemId });
        }
      }
      const channel: ChannelDefaults | null = platformId ? { platformId, encoder, bitrateKbps: kbps } : { encoder, bitrateKbps: kbps };
      onDone({ channel, openChannel: openChannel && !!platformId });
    } catch (e) {
      setError(describeError(lang, e));
    } finally {
      setBusy(false);
    }
  };

  const dev = (saved: string, list: AudioDevices['inputs']) =>
    deviceOptions(saved, list, { def: t('audio.deviceDefault'), missing: (id) => t('audio.deviceMissingId', { id: id.slice(0, 24) }) });

  const body = () => {
    switch (step) {
      case 'goal':
        return (
          <>
            <h4>{t('p14.goal.purpose')}</h4>
            <div className="wiz__cards" role="radiogroup" aria-label={t('p14.goal.purpose')}>
              {PURPOSES.map((p) => (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={purpose === p}
                  className={`wiz__card${purpose === p ? ' is-on' : ''}`}
                  data-testid={`wiz-purpose-${p}`}
                  onClick={() => {
                    setPurpose(p);
                    setFps(defaultFps(p, hw.hardware));
                    setBitrate(null);
                  }}
                >
                  <strong>{t(`p14.purpose.${p}` as MessageKey)}</strong>
                  <span className="small muted">{t(`p14.purpose.${p}.hint` as MessageKey)}</span>
                </button>
              ))}
            </div>
            <h4>{t('p14.goal.platform')}</h4>
            <div className="wiz__chips" role="radiogroup" aria-label={t('p14.goal.platform')}>
              <button type="button" role="radio" aria-checked={platformId === ''} className={`wiz__chip${platformId === '' ? ' is-on' : ''}`} data-testid="wiz-platform-none" onClick={() => setPlatformId('')}>
                {t('p14.goal.platformLater')}
              </button>
              {platforms.map((p) => (
                <button key={p.id} type="button" role="radio" aria-checked={platformId === p.id} className={`wiz__chip${platformId === p.id ? ' is-on' : ''}`} data-testid={`wiz-platform-${p.id}`} onClick={() => setPlatformId(p.id)}>
                  <PlatformMark adapter={p.id} size="sm" /> {platformText(t, 'name', p.id, p.name)}
                </button>
              ))}
            </div>
            <p className="small muted">{t('p14.goal.platformNote')}</p>
          </>
        );
      case 'shape':
        return (
          <>
            <div className="wiz__cards" role="radiogroup" aria-label={t('p14.shape.title')}>
              {(['landscape', 'portrait', 'custom'] as const).map((s) => (
                <button key={s} type="button" role="radio" aria-checked={shape === s} className={`wiz__card${shape === s ? ' is-on' : ''}`} data-testid={`wiz-shape-${s}`} onClick={() => pickShape(s)}>
                  <strong>{t(`p14.shape.${s}` as MessageKey)}</strong>
                  <span className="small muted">{t(`p14.shape.${s}.hint` as MessageKey)}</span>
                </button>
              ))}
            </div>
            <p className="small mono" data-testid="wiz-size">
              {w}×{h} · {t(`p13.video.orient.${orientation(w, h)}` as MessageKey)}
            </p>
            {shape === 'custom' && <ResolutionFields id="wiz" canvas w={w} h={h} lock={lock} onLock={setLock} onChange={(nw, nh) => setSize([nw, nh])} />}
            {!sizeOk && <p className="small output__error">{t('p14.shape.invalid')}</p>}
          </>
        );
      case 'hardware':
        return (
          <>
            <dl className="wiz__facts" data-testid="wiz-hardware">
              <dt>{t('p14.hw.encoders')}</dt>
              <dd>
                {state.capabilities?.videoEncoders?.length ? (
                  <ul className="wiz__list">
                    {state.capabilities.videoEncoders.map((e) => (
                      <li key={e.id}>
                        <span className="mono">{e.kind}</span> · {e.name}
                      </li>
                    ))}
                  </ul>
                ) : (
                  t('p14.hw.unknown')
                )}
              </dd>
              <dt>{t('p14.hw.cpu')}</dt>
              <dd>{hints.cores ? t('p14.hw.cores', { n: hints.cores }) : t('p14.hw.unknown')}</dd>
              <dt>{t('p14.hw.gpu')}</dt>
              <dd>{hints.gpu ?? t('p14.hw.unknown')}</dd>
            </dl>
            <p data-testid="wiz-encoder-rec">{hw.hardware ? t('p14.hw.recHw') : t('p14.hw.recCpu')}</p>
            <p className="small muted">{t('p14.hw.note')}</p>
            <EncoderTrial
              width={w}
              height={h}
              bitrateKbps={kbps}
              live={live}
              chosen={encoder}
              onPick={(kind) => setPicked(kind as VideoEncoderKind)}
              onLower={
                Math.min(w, h) > 720 || rate > 30
                  ? () => {
                      // one step down, as OBS's wizard does: first the size to 720p, then 30 FPS
                      if (Math.min(w, h) > 720) {
                        setSize(w >= h ? [1280, 720] : [720, 1280]);
                        setShape('custom');
                      } else {
                        setFps(30);
                        setFpsDen(1);
                      }
                      setBitrate(null);
                    }
                  : undefined
              }
            />
          </>
        );
      case 'quality':
        return (
          <>
            <div className="cfg-row">
              <FpsField fps={fps} den={fpsDen} testId="wiz-fps" onChange={(n, d) => (setFps(n), setFpsDen(d), setBitrate(null))} />
              <label className="cfg-field">
                <span className="cfg-field__label small muted">{t('p14.q.bitrate')}</span>
                <input type="number" min={500} max={50000} step={500} value={kbps} data-testid="wiz-bitrate" onChange={(e) => setBitrate(Math.max(500, Math.min(50000, Number(e.target.value) || recommended)))} />
              </label>
              <Button small disabled={bitrate === null} onClick={() => setBitrate(null)}>
                {t('p14.q.useRec')}
              </Button>
            </div>
            <dl className="wiz__facts">
              <dt>{t('p14.q.resolution')}</dt>
              <dd className="mono">
                {w}×{h} @ {formatFps(rate)}
              </dd>
              <dt>{t('p14.q.recommended')}</dt>
              <dd className="mono" data-testid="wiz-bitrate-rec">
                {recommended} kbps
              </dd>
              <dt>{t('p14.q.encoder')}</dt>
              <dd className="mono">{encoder}</dd>
            </dl>
            {warnings.map((x) => (
              <p key={x.code} className="small output__error" role="alert">
                {t(`finding.${x.code}` as MessageKey, { a: x.a, b: x.b })}
              </p>
            ))}
            {platform && !platform.verified && <p className="small muted">{t('p14.q.unverified', { name: platform.name })}</p>}
            <p className="small muted">{t('p14.q.note')}</p>
            <BandwidthTrial bitrateKbps={kbps} live={live} onUse={(v) => setBitrate(v)} />
          </>
        );
      case 'audio':
        return (
          <>
            <p className="small muted">{t('p14.audio.consent')}</p>
            <div className="wiz__audio">
              <label>
                <input type="checkbox" checked={desktopOn} data-testid="wiz-desktop-on" onChange={(e) => setDesktopOn(e.target.checked)} /> {t('audio.role.desktop')}
              </label>
              <select value={desktopDev} disabled={!desktopOn} aria-label={t('audio.role.desktop')} onChange={(e) => setDesktopDev(e.target.value)}>
                {dev(desktopDev, devices?.outputs ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <label>
                <input type="checkbox" checked={micOn} data-testid="wiz-mic-on" onChange={(e) => setMicOn(e.target.checked)} /> {t('audio.role.mic')}
              </label>
              <select value={micDev} disabled={!micOn} aria-label={t('audio.role.mic')} onChange={(e) => setMicDev(e.target.value)}>
                {dev(micDev, devices?.inputs ?? []).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <p className="small muted">{devices ? t('audio.deviceCount', { i: devices.inputs.filter((d) => d.id !== 'default').length, o: devices.outputs.filter((d) => d.id !== 'default').length }) : t('props.loading')}</p>
          </>
        );
      case 'scene':
        return (
          <>
            <div className="wiz__cards" role="radiogroup" aria-label={t('p14.scene.title')}>
              {(['empty', 'display', 'camera'] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={sceneKind === k} className={`wiz__card${sceneKind === k ? ' is-on' : ''}`} data-testid={`wiz-scene-${k}`} onClick={() => setSceneKind(k)}>
                  <strong>{t(`p14.scene.${k}` as MessageKey)}</strong>
                  <span className="small muted">{t(`p14.scene.${k}.hint` as MessageKey)}</span>
                </button>
              ))}
            </div>
            {sceneKind !== 'empty' && <p className="small muted">{t('p14.scene.consent')}</p>}
          </>
        );
      case 'review':
        return (
          <>
            <p className="small muted">{t('p14.review.intro', { name: profile?.name ?? '-' })}</p>
            {live && <p className="small output__error">{t('p13.video.liveLocked')}</p>}
            <ul className="wiz__review" data-testid="wiz-review">
              <li>
                <label>
                  <input type="checkbox" checked={apply.video && !live} disabled={live} data-testid="wiz-apply-video" onChange={(e) => setApply({ ...apply, video: e.target.checked })} />{' '}
                  {t('p14.review.video', { w, h, fps: formatFps(rate) })}
                </label>
              </li>
              <li>
                <label>
                  <input type="checkbox" checked={apply.audio} data-testid="wiz-apply-audio" onChange={(e) => setApply({ ...apply, audio: e.target.checked })} />{' '}
                  {t('p14.review.audio', { d: desktopOn ? t('p14.on') : t('p14.off'), m: micOn ? t('p14.on') : t('p14.off') })}
                </label>
              </li>
              <li>
                <label>
                  <input type="checkbox" checked={apply.scene} disabled={sceneKind === 'empty'} data-testid="wiz-apply-scene" onChange={(e) => setApply({ ...apply, scene: e.target.checked })} />{' '}
                  {t(`p14.review.scene.${sceneKind}` as MessageKey)}
                </label>
              </li>
              <li>
                {t('p14.review.channel', { name: platform?.name ?? t('p14.goal.platformLater'), kbps })}
                {platformId && (
                  <label className="small">
                    <br />
                    <input type="checkbox" checked={openChannel} data-testid="wiz-open-channel" onChange={(e) => setOpenChannel(e.target.checked)} /> {t('p14.review.openChannel')}
                  </label>
                )}
              </li>
            </ul>
            <dl className="wiz__facts" data-testid="wiz-upload">
              <dt>{t('p14.review.upload1')}</dt>
              <dd className="mono">
                {(estimate / 1000).toFixed(1)} Mbps ({kbps}+{AUDIO_KBPS} kbps)
              </dd>
              {channelsNow > 0 && (
                <>
                  <dt>{t('p14.review.uploadN', { n: channelsNow + 1 })}</dt>
                  <dd className="mono">{(estimateNow / 1000).toFixed(1)} Mbps</dd>
                </>
              )}
              <dt>{t('p14.review.headroom')}</dt>
              <dd className="mono">{(headroomKbps(estimateNow) / 1000).toFixed(1)} Mbps</dd>
            </dl>
            <p className="small muted">{t('p14.review.uploadNote')}</p>
            {channelsNow > 0 && <p className="small muted">{t('p14.review.keepChannels', { n: channelsNow })}</p>}
          </>
        );
    }
  };

  return (
    <Dialog
      title={t('p14.wiz.title')}
      className="ui-dialog--wide wiz"
      actions={
        <>
          <span className="grow small output__error" role="alert">
            {error}
          </span>
          <Button onClick={onClose} disabled={busy} data-testid="wiz-cancel">
            {t('close.cancel')}
          </Button>
          <Button disabled={idx === 0 || busy} onClick={() => setStep(STEPS[idx - 1])} data-testid="wiz-back">
            {t('guide.prev')}
          </Button>
          {step !== 'review' ? (
            <Button variant="primary" disabled={step === 'shape' && !sizeOk} onClick={() => setStep(STEPS[idx + 1])} data-testid="wiz-next">
              {t('guide.next')}
            </Button>
          ) : (
            <Button variant="primary" disabled={busy || !profile} onClick={() => void finish()} data-testid="wiz-finish">
              {t('p14.wiz.apply')}
            </Button>
          )}
        </>
      }
    >
      <div className="wiz__layout" data-testid="wizard" data-step={step}>
        <ol className="wiz__steps" aria-label={t('p14.wiz.steps')}>
          {STEPS.map((s, i) => (
            <li key={s} className={s === step ? 'is-current' : i < idx ? 'is-done' : ''} aria-current={s === step ? 'step' : undefined}>
              {t(`p14.step.${s}` as MessageKey)}
            </li>
          ))}
        </ol>
        <div className="wiz__body">
          <h3 className="wiz__title">{t(`p14.step.${step}` as MessageKey)}</h3>
          {body()}
        </div>
      </div>
    </Dialog>
  );
}
