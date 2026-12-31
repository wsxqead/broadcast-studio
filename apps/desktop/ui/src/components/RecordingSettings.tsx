import { EncoderAdvanced, RateControlSelect, useEncoderProperties } from './EncoderOptions';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../app/context';
import { describeError } from '../app/errors';
import { useLang, useT, type MessageKey } from '../i18n';
import { BridgeError } from '../protocol/bridge';
import {
  AUDIO_TRACKS,
  RECORD_FORMATS,
  type AppSettings,
  type EncoderCapability,
  type FolderCheck,
  type RateControl,
  type RecordFormat,
  type RecordingPresetDoc,
  type RecordingVideo,
  type StreamPresetDoc,
  type VideoEncoderKind,
} from '../protocol/types';
import { Button } from './ui/Button';

/** File extension the host adds for a format (output_session.cpp record_format_info). */
export function formatExtension(format: RecordFormat | undefined): string {
  switch (format ?? 'mp4') {
    case 'mkv':
      return '.mkv';
    case 'mov':
    case 'fragmented_mov':
      return '.mov';
    case 'flv':
      return '.flv';
    case 'mpegts':
      return '.ts';
    case 'hls':
      return '.m3u8';
    default:
      return '.mp4';
  }
}

/** Formats that can hold the codec (no AV1 in MOV; same rule as the host). */
export function formatSupports(format: RecordFormat, encoder: VideoEncoderKind): boolean {
  if (format === 'flv') return !encoder.endsWith('av1') && !encoder.includes('hevc');
  return !encoder.endsWith('av1') || format === 'mkv' || format === 'mp4' || format === 'fragmented_mp4';
}

/** The name a recording started at `when` would get (before " (2)" for a taken name). */
export function previewFileName(pattern: string, format: RecordFormat | undefined, when: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const year = String(when.getFullYear());
  const [month, day, hour, minute, second] = [when.getMonth() + 1, when.getDate(), when.getHours(), when.getMinutes(), when.getSeconds()].map(two);
  const parts: Record<string, string> = {
    CCYY: year, YY: year.slice(2), MM: month, DD: day, hh: hour, mm: minute, ss: second,
    Y: year, y: year.slice(2), m: month, d: day, H: hour, M: minute, S: second,
    // Taken from the video settings when the recording starts; examples here.
    FPS: '60', CRES: '1920x1080', ORES: '1920x1080', VF: 'NV12',
  };
  return pattern.replace(/%(CCYY|CRES|ORES|FPS|YY|MM|DD|hh|mm|ss|VF|Y|m|d|H|M|S|y)/g, (_, k: string) => parts[k]) + formatExtension(format);
}

export function formatBytes(n: number): string {
  if (n < 0) return '?';
  const gb = n / 1024 ** 3;
  return gb >= 10 ? `${gb.toFixed(0)} GB` : gb >= 1 ? `${gb.toFixed(1)} GB` : `${(n / 1024 ** 2).toFixed(0)} MB`;
}

const FALLBACK_ENCODERS: EncoderCapability[] = [
  { kind: 'nvenc', id: 'obs_nvenc_h264_tex', name: 'NVIDIA NVENC H.264' },
  { kind: 'x264', id: 'obs_x264', name: 'x264' },
];

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="cfg-field">
      <span className="cfg-field__label small muted">{label}</span>
      {children}
      {hint && <span className="small muted">{hint}</span>}
    </label>
  );
}

/**
 * Recording folder (program setting, not part of a preset: presets stay
 * portable). Applied with settings.set; the host checks it again when a
 * recording starts (exists/created, writable, free space).
 */
export function RecordingFolderField({ recordingOn }: { recordingOn: boolean }) {
  const { bridge } = useApp();
  const t = useT();
  const lang = useLang();
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [check, setCheck] = useState<FolderCheck | null>(null);
  const [error, setError] = useState('');

  const recheck = useCallback(
    (folder?: string) =>
      bridge
        .request<FolderCheck>('recording.check', folder ? { folder } : {})
        .then(setCheck)
        .catch(() => setCheck(null)),
    [bridge],
  );
  useEffect(() => {
    void bridge.request<AppSettings>('settings.get').then((s) => {
      setSaved(s.recordingFolder ?? '');
      setDraft(s.recordingFolder ?? '');
    });
    void recheck();
  }, [bridge, recheck]);

  const apply = (folder: string) =>
    bridge
      .request('settings.set', { recordingFolder: folder })
      .then(() => {
        setSaved(folder);
        setDraft(folder);
        setError('');
        return recheck(folder || undefined);
      })
      .catch((e: unknown) => setError(describeError(lang, e)));

  const status = !check
    ? ''
    : !check.absolute
      ? t('rec.folderInvalid')
      : !check.exists
        ? t('rec.folderMissing', { free: formatBytes(check.freeBytes) })
        : !check.writable
          ? t('rec.folderReadOnly')
          : t('rec.folderOk', { free: formatBytes(check.freeBytes), total: formatBytes(check.totalBytes) });
  return (
    <fieldset className="cfg-fields rec-folder" disabled={recordingOn}>
      <Field label={t('rec.folder')} hint={recordingOn ? t('reason.recording_on') : t('rec.folderHint')}>
        <div className="cfg-row">
          <input
            type="text"
            className="grow"
            value={draft}
            placeholder={check?.defaultFolder ?? ''}
            spellCheck={false}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => draft && void recheck(draft)}
          />
          <Button
            small
            onClick={() =>
              bridge
                .request<{ path: string }>('dialog.openFile', { mode: 'dir', ...(draft || check?.folder ? { defaultPath: draft || check?.folder } : {}) }, 600000)
                .then((r) => apply(r.path))
                .catch((e: unknown) => {
                  if (!(e instanceof BridgeError && e.message.startsWith('cancelled|'))) setError(describeError(lang, e));
                })
            }
          >
            {t('props.browse')}
          </Button>
          <Button small variant="primary" disabled={saved === null || draft === saved} onClick={() => void apply(draft.trim())}>
            {t('cfg.save')}
          </Button>
          <Button small disabled={saved === ''} onClick={() => void apply('')}>
            {t('rec.folderDefault')}
          </Button>
        </div>
      </Field>
      <p className={`small ${check && (!check.writable || !check.absolute) && check.exists ? 'output__error' : 'muted'}`} data-testid="rec-folder-status">
        {status}
      </p>
      {error && <p className="small output__error">{error}</p>}
    </fieldset>
  );
}

/** Settings for what happens around streaming and recording; saved as soon as one is changed. */
export function AutomationFields() {
  const { bridge } = useApp();
  const t = useT();
  const [s, setS] = useState<AppSettings | null>(null);
  useEffect(() => {
    void bridge.request<AppSettings>('settings.get').then(setS);
  }, [bridge]);
  if (!s) return null;
  const save = (patch: Partial<AppSettings>) => {
    setS({ ...s, ...patch });
    void bridge.request('settings.set', patch).catch(() => undefined);
  };
  return (
    <fieldset className="cfg" data-testid="automation">
      <legend>{t('auto.title')}</legend>
      {(['autoRecord', 'autoReplay', 'confirmStreamStart', 'confirmStreamStop'] as const).map((key) => (
        <label className="small" key={key}>
          <input type="checkbox" data-testid={`auto-${key}`} checked={!!s[key]} onChange={(e) => save({ [key]: e.target.checked })} /> {t(`auto.${key}`)}
        </label>
      ))}
      {(['streamTimerMinutes', 'recordTimerMinutes'] as const).map((key) => (
        <label className="cfg-field" key={key}>
          <span className="cfg-field__label small muted">{t(`auto.${key}`)}</span>
          <input type="number" min={0} max={1440} data-testid={`auto-${key}`} value={s[key] ?? 0} onChange={(e) => save({ [key]: Math.min(1440, Math.max(0, Math.trunc(Number(e.target.value)) || 0)) })} />
        </label>
      ))}
    </fieldset>
  );
}

/** Recording preset form (Phase 5.4): format, encoder (own or shared with a stream preset), quality, tracks. */
export function RecordingFields({
  doc,
  set,
  streamPresets,
  encoders,
  locked,
}: {
  doc: RecordingPresetDoc;
  set: (d: RecordingPresetDoc) => void;
  streamPresets: StreamPresetDoc[];
  encoders?: EncoderCapability[];
  locked: boolean;
}) {
  const t = useT();
  const format: RecordFormat = doc.container ?? 'mp4';
  const mode = doc.encoderMode ?? 'own';
  const v = doc.video;
  const rc: RateControl = v.rateControl ?? 'cbr';
  const list = encoders && encoders.length > 0 ? encoders : FALLBACK_ENCODERS;
  const video = (patch: Partial<RecordingVideo>) => set({ ...doc, video: { ...v, ...patch } });
  const encoderDesc = useEncoderProperties(v.encoder, rc, v.settings);
  const tracks = new Set((doc.audio.tracks ?? [{ track: 1 }]).map((x) => x.track));
  const setTrack = (n: number, on: boolean) => {
    const next = new Set(tracks);
    if (on) next.add(n);
    else next.delete(n);
    if (next.size === 0) return; // at least one track
    set({ ...doc, audio: { ...doc.audio, tracks: [...next].sort((a, b) => a - b).map((track) => ({ track })) } });
  };
  const shared = streamPresets.find((s) => s.id === doc.streamPresetId);
  const codec: VideoEncoderKind = mode === 'stream' ? (shared?.video.encoder ?? 'nvenc') : v.encoder;
  return (
    <fieldset className="cfg-fields" disabled={locked}>
      {locked && <p className="small warning">{t('reason.recording_on')}</p>}
      <Field label={t('cfg.pattern')} hint={t('rec.patternHint', { name: previewFileName(doc.fileNamePattern, format, new Date()) })}>
        <input type="text" value={doc.fileNamePattern} spellCheck={false} onChange={(e) => set({ ...doc, fileNamePattern: e.target.value })} />
      </Field>
      <Field label={t('cfg.container')} hint={t(`rec.formatHint.${format}` as MessageKey)}>
        <select value={format} onChange={(e) => set({ ...doc, container: e.target.value as RecordFormat })}>
          {RECORD_FORMATS.map((f) => (
            <option key={f} value={f} disabled={!formatSupports(f, codec)}>
              {t(`rec.format.${f}` as MessageKey)}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t('rec.encoderMode')}>
        <div className="cfg-row">
          <label className="radio-row">
            <input type="radio" checked={mode === 'own'} onChange={() => set({ ...doc, encoderMode: 'own' })} />
            {t('rec.encoderOwn')}
          </label>
          <label className="radio-row">
            <input
              type="radio"
              checked={mode === 'stream'}
              disabled={streamPresets.length === 0}
              onChange={() => set({ ...doc, encoderMode: 'stream', streamPresetId: doc.streamPresetId || streamPresets[0]?.id || '' })}
            />
            {t('rec.encoderStream')}
          </label>
        </div>
      </Field>
      {mode === 'stream' ? (
        <>
          <Field label={t('rec.sharedPreset')} hint={t('rec.sharedHint')}>
            <select value={doc.streamPresetId ?? ''} onChange={(e) => set({ ...doc, streamPresetId: e.target.value })}>
              {streamPresets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          {shared && (
            <p className="small muted">
              {t('rec.sharedSummary', {
                enc: shared.video.encoder,
                size: `${shared.video.width}×${shared.video.height}`,
                kbps: shared.video.bitrateKbps,
              })}
            </p>
          )}
        </>
      ) : (
        <>
          <Field label={t('cfg.encoder')}>
            <select value={v.encoder} onChange={(e) => video({ encoder: e.target.value as VideoEncoderKind, rateControl: 'cbr', settings: {} })}>
              {list.map((enc) => (
                <option key={enc.kind} value={enc.kind}>
                  {enc.name}
                </option>
              ))}
              {!list.some((enc) => enc.kind === v.encoder) && <option value={v.encoder}>{t('rec.encoderUnavailable', { name: v.encoder })}</option>}
            </select>
          </Field>
          <div className="cfg-row">
            <Field label={t('cfg.outputSize')}>
              <select
                value={`${v.width}x${v.height}`}
                onChange={(e) => {
                  const [width, height] = e.target.value.split('x').map(Number);
                  video({ width, height });
                }}
              >
                {[
                  [3840, 2160],
                  [2560, 1440],
                  [1920, 1080],
                  [1280, 720],
                ].map(([a, b]) => (
                  <option key={`${a}x${b}`} value={`${a}x${b}`}>
                    {a}×{b}
                  </option>
                ))}
                {![3840, 2560, 1920, 1280].includes(v.width) && <option value={`${v.width}x${v.height}`}>{`${v.width}×${v.height}`}</option>}
              </select>
            </Field>
            <Field label={t('cfg.fpsDivisor')}>
              <select value={v.fpsDivisor} onChange={(e) => video({ fpsDivisor: Number(e.target.value) })}>
                <option value={1}>{t('cfg.fpsFull')}</option>
                <option value={2}>{t('cfg.fpsHalf')}</option>
              </select>
            </Field>
          </div>
          <div className="cfg-row">
            <Field label={t('rec.quality')} hint={t('rec.qualityHint')}>
              <select
                data-testid="rec-quality"
                value={rc === 'lossless' ? 'lossless' : rc === 'cqp' && v.cqLevel === 18 ? 'high' : rc === 'cqp' && v.cqLevel === 23 ? 'standard' : rc === 'cqp' && v.cqLevel === 28 ? 'small' : ''}
                onChange={(e) => {
                  const q = e.target.value;
                  if (q === 'lossless') video({ rateControl: 'lossless' });
                  else if (q) video({ rateControl: 'cqp', cqLevel: q === 'high' ? 18 : q === 'standard' ? 23 : 28 });
                }}
              >
                <option value="">{t('rec.q.custom')}</option>
                <option value="small">{t('rec.q.small')}</option>
                <option value="standard">{t('rec.q.standard')}</option>
                <option value="high">{t('rec.q.high')}</option>
                {encoderDesc?.rateControls.some((r) => r.value === 'lossless') && <option value="lossless">{t('rec.q.lossless')}</option>}
              </select>
            </Field>
            <Field label={t('rec.rateControl')} hint={t(`rec.rc.${rc}Hint` as MessageKey)}>
              <RateControlSelect value={rc} desc={encoderDesc} onChange={(rateControl) => video({ rateControl })} />
            </Field>
            {rc === 'lossless' ? null : rc === 'cqp' || rc === 'cqvbr' ? (
              <Field label={t('rec.cqLevel')}>
                <input type="number" min={1} max={51} value={v.cqLevel ?? 23} onChange={(e) => video({ cqLevel: Number(e.target.value) })} />
              </Field>
            ) : (
              <Field label={t('cfg.bitrate')}>
                <input type="number" min={300} max={50000} value={v.bitrateKbps} onChange={(e) => video({ bitrateKbps: Number(e.target.value) })} />
              </Field>
            )}
            <Field label={t('cfg.keyint')}>
              <input type="number" min={1} max={10} value={v.keyintSec} onChange={(e) => video({ keyintSec: Number(e.target.value) })} />
            </Field>
          </div>
          <EncoderAdvanced desc={encoderDesc} settings={v.settings} onChange={(settings) => video({ settings })} />
          <Field label={t('cfg.audioBitrate')}>
            <select value={doc.audio.codec ?? 'aac'} data-testid="rec-audio-codec" aria-label={t('rec.audioCodec')} onChange={(e) => set({ ...doc, audio: { ...doc.audio, codec: e.target.value as NonNullable<RecordingPresetDoc['audio']['codec']> } })}>
              <option value="aac">AAC</option>
              <option value="opus">Opus (MKV·MP4)</option>
              <option value="flac">FLAC (MKV·MP4)</option>
              <option value="alac">ALAC (MKV·MP4·MOV)</option>
              <option value="pcm">PCM 16-bit (MKV·MOV)</option>
              <option value="pcm24">PCM 24-bit (MKV·MOV)</option>
              <option value="pcm32f">PCM 32-bit float (MKV·MOV)</option>
            </select>
            <select value={doc.audio.bitrateKbps} onChange={(e) => set({ ...doc, audio: { ...doc.audio, bitrateKbps: Number(e.target.value) } })}>
              {[96, 128, 160, 192, 256, 320].map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </Field>
        </>
      )}
      <Field label={t('rec.split')} hint={t('rec.splitHint')}>
        <input
          type="checkbox"
          checked={doc.split?.enabled ?? false}
          onChange={(e) => set({ ...doc, split: { minutes: doc.split?.minutes ?? 15, sizeMb: doc.split?.sizeMb ?? 0, enabled: e.target.checked } })}
          data-testid="rec-split-enabled"
        />
      </Field>
      {doc.split?.enabled && (
        <div className="cfg-row">
          <Field label={t('rec.splitMinutes')}>
            <input type="number" min={0} max={1440} value={doc.split.minutes} onChange={(e) => set({ ...doc, split: { ...doc.split!, minutes: Number(e.target.value) } })} />
          </Field>
          <Field label={t('rec.splitSize')}>
            <input type="number" min={0} max={100000} value={doc.split.sizeMb} onChange={(e) => set({ ...doc, split: { ...doc.split!, sizeMb: Number(e.target.value) } })} />
          </Field>
        </div>
      )}
      {mode === 'own' && (
        <Field label={t('rec.separateEncoder')} hint={t('rec.separateEncoderHint')}>
          <input type="checkbox" checked={doc.separateEncoder ?? false} onChange={(e) => set({ ...doc, separateEncoder: e.target.checked })} />
        </Field>
      )}
      <Field label={t('rec.autoRemux')} hint={t('rec.autoRemuxHint')}>
        <input type="checkbox" checked={doc.autoRemux ?? false} onChange={(e) => set({ ...doc, autoRemux: e.target.checked })} />
      </Field>
      <div className="cfg-row">
        <Field label={t('replay.seconds')} hint={t('replay.hint')}>
          <input type="number" min={5} max={21600} value={doc.replay?.seconds ?? 20} onChange={(e) => set({ ...doc, replay: { maxMb: doc.replay?.maxMb ?? 512, seconds: Number(e.target.value) } })} />
        </Field>
        <Field label={t('replay.maxMb')}>
          <input type="number" min={16} max={8192} value={doc.replay?.maxMb ?? 512} onChange={(e) => set({ ...doc, replay: { seconds: doc.replay?.seconds ?? 20, maxMb: Number(e.target.value) } })} />
        </Field>
      </div>
      <Field label={t('rec.tracks')} hint={t('rec.tracksHint')}>
        <div className="cfg-row" role="group" aria-label={t('rec.tracks')}>
          {AUDIO_TRACKS.map((n) => (
            <label key={n} className="radio-row">
              <input type="checkbox" checked={tracks.has(n)} onChange={(e) => setTrack(n, e.target.checked)} />
              {n}
            </label>
          ))}
        </div>
      </Field>
    </fieldset>
  );
}

/** Tray and safe mode (program settings). */
export function EnvironmentFields() {
  const { bridge } = useApp();
  const t = useT();
  const [s, setS] = useState<AppSettings | null>(null);
  useEffect(() => {
    void bridge.request<AppSettings>('settings.get').then(setS);
  }, [bridge]);
  if (!s) return null;
  const save = (patch: Partial<AppSettings>) => {
    setS({ ...s, ...patch });
    void bridge.request('settings.set', patch).catch(() => undefined);
  };
  return (
    <fieldset className="cfg" data-testid="environment">
      <legend>{t('env.title')}</legend>
      {(['trayEnabled', 'trayMinimize', 'trayStart', 'safeModeNext'] as const).map((key) => (
        <label className="small" key={key}>
          <input type="checkbox" data-testid={`env-${key}`} checked={!!s[key]} disabled={(key === 'trayMinimize' || key === 'trayStart') && !s.trayEnabled} onChange={(e) => save({ [key]: e.target.checked })} /> {t(`env.${key}`)}
        </label>
      ))}
    </fieldset>
  );
}
