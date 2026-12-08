import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';
import type { AudioDevice, AudioDevices, AudioPresetDoc } from '../protocol/types';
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
  const select = (key: 'desktopDevice' | 'micDevice', list: AudioDevice[]) => {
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
  const capturing = (doc.desktopDevice || 'disabled') !== 'disabled' || (doc.micDevice || 'disabled') !== 'disabled';
  return (
    <>
      <Field label={t('cfg.sampleRate')} hint={t('audio.sampleRateHint')}>
        <span className="mono">{doc.sampleRate} Hz</span>
      </Field>
      <Field label={t('audio.role.desktop')} hint={t('audio.desktopHint')}>
        {select('desktopDevice', devices?.outputs ?? [])}
      </Field>
      <Field label={t('audio.role.mic')} hint={t('audio.micHint')}>
        {select('micDevice', devices?.inputs ?? [])}
      </Field>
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
