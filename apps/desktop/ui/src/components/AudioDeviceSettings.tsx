import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';
import { GLOBAL_SLOTS, type AppSettings, type AudioDevice, type AudioDevices, type AudioPresetDoc } from '../protocol/types';
import { applyMixerSettings } from '../state/mixerPrefs';
import { Button } from './ui/Button';

/**
 * Options of a device select: "not used", "Windows default", the devices
 * Windows lists now, and the saved id when Windows does not list it (shown as
 * not found, kept until the user picks another one).
 */
export function deviceOptions(
  saved: string,
  devices: AudioDevice[],
  labels: { off?: string; def: string; missing: (id: string) => string },
): { value: string; label: string; missing?: boolean }[] {
  const out: { value: string; label: string; missing?: boolean }[] = [];
  if (labels.off !== undefined) out.push({ value: 'disabled', label: labels.off });
  out.push({ value: 'default', label: labels.def });
  for (const d of devices) if (d.id !== 'default') out.push({ value: d.id, label: d.name });
  if (saved && !out.some((o) => o.value === saved)) out.push({ value: saved, label: labels.missing(saved), missing: true });
  return out;
}

function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="cfg-field">
      <span className="cfg-field__label small muted">{label}</span>
      {children}
      {hint && <span className="small muted">{hint}</span>}
    </label>
  );
}

const SPEAKERS = ['mono', 'stereo', '2.1', '4.0', '4.1', '5.1', '7.1'];

/** Program-wide audio settings (not part of a preset). */
function AudioProgramSettings() {
  const { bridge } = useApp();
  const t = useT();
  const [s, setS] = useState<AppSettings | null>(null);
  useEffect(() => {
    void bridge.request<AppSettings>('settings.get').then(setS);
  }, [bridge]);
  if (!s) return null;
  const save = (patch: Partial<AppSettings>) => {
    const next = { ...s, ...patch };
    setS(next);
    applyMixerSettings(next);
    void bridge.request('settings.set', patch).catch(() => undefined);
  };
  return (
    <fieldset className="cfg" data-testid="audio-program">
      <legend>{t('audio.program.title')}</legend>
      <Field label={t('cfg.sampleRate')} hint={t('audio.program.restart')}>
        <select data-testid="audio-rate" value={s.audioSampleRate ?? 48000} onChange={(e) => save({ audioSampleRate: Number(e.target.value) })}>
          <option value={44100}>44100 Hz</option>
          <option value={48000}>48000 Hz</option>
        </select>
      </Field>
      <Field label={t('audio.program.speakers')} hint={t('audio.program.restart')}>
        <select data-testid="audio-speakers" value={s.audioSpeakers ?? 'stereo'} onChange={(e) => save({ audioSpeakers: e.target.value })}>
          {SPEAKERS.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </Field>
      {(['audioLowLatency', 'audioNoDucking', 'meterTruePeak', 'mixerVertical'] as const).map((key) => (
        <label className="small" key={key}>
          <input type="checkbox" data-testid={key} checked={!!s[key]} onChange={(e) => save({ [key]: e.target.checked })} /> {t(`audio.program.${key}`)}
        </label>
      ))}
      <Field label={t('audio.program.meterDecay')}>
        <select data-testid="meter-decay" value={s.meterDecay ?? 'fast'} onChange={(e) => save({ meterDecay: e.target.value as 'fast' | 'medium' | 'slow' })}>
          {(['fast', 'medium', 'slow'] as const).map((v) => (
            <option key={v} value={v}>
              {t(`audio.program.decay.${v}`)}
            </option>
          ))}
        </select>
      </Field>
    </fieldset>
  );
}

/**
 * Audio preset form (Phase 5.4): global desktop audio and microphone devices
 * (nothing is captured while "not used"), monitoring device. The device lists
 * come from the host (audio.devices: read from Windows, no device opened).
 */
export function AudioPresetFields({ doc, set }: { doc: AudioPresetDoc; set: (d: AudioPresetDoc) => void }) {
  const { bridge } = useApp();
  const t = useT();
  const [devices, setDevices] = useState<AudioDevices | null>(null);
  const refresh = useCallback(() => {
    void bridge
      .request<AudioDevices>('audio.devices')
      .then(setDevices)
      .catch(() => setDevices(null));
  }, [bridge]);
  useEffect(() => refresh(), [refresh]);

  const labels = (off: boolean) => ({
    off: off ? t('audio.deviceOff') : undefined,
    def: t('audio.deviceDefault'),
    missing: (id: string) => t('audio.deviceMissingId', { id: id.length > 24 ? `${id.slice(0, 24)}…` : id }),
  });
  const select = (key: `${(typeof GLOBAL_SLOTS)[number]}Device`, list: AudioDevice[]) => {
    const value = doc[key] || 'disabled';
    return (
      <select value={value} onChange={(e) => set({ ...doc, [key]: e.target.value })}>
        {deviceOptions(value, list, labels(true)).map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    );
  };
  const capturing = GLOBAL_SLOTS.some((slot) => (doc[`${slot}Device`] || 'disabled') !== 'disabled');
  return (
    <>
      {GLOBAL_SLOTS.map((slot) => (
        <Field key={slot} label={t(`audio.role.${slot}`)} hint={slot === 'desktop' ? t('audio.desktopHint') : slot === 'mic' ? t('audio.micHint') : undefined}>
          {select(`${slot}Device`, (slot.startsWith('desktop') ? devices?.outputs : devices?.inputs) ?? [])}
        </Field>
      ))}
      <Field label={t('audio.monitoringDevice')} hint={t('audio.monitoringDeviceHint')}>
        <select value={doc.monitoringDevice ?? 'default'} onChange={(e) => set({ ...doc, monitoringDevice: e.target.value })}>
          {deviceOptions(doc.monitoringDevice ?? 'default', devices?.monitoring ?? [], labels(false)).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>
      {capturing && <p className="small warning">{t('audio.captureConsent')}</p>}
      <AudioProgramSettings />
      <div className="cfg-row">
        <Button small onClick={refresh}>
          {t('audio.refreshDevices')}
        </Button>
        <span className="small muted">
          {devices
            ? t('audio.deviceCount', { i: devices.inputs.filter((d) => d.id !== 'default').length, o: devices.outputs.filter((d) => d.id !== 'default').length })
            : t('props.loading')}
          {devices && !devices.processCapture ? ` · ${t('audio.noProcessCapture')}` : ''}
        </span>
      </div>
    </>
  );
}
