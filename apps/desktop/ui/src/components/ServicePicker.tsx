import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';

interface Service {
  name: string;
  common: boolean;
  servers: { name: string; url: string }[];
  keyintSec?: number;
  maxVideoKbps?: number;
  maxAudioKbps?: number;
}

/** The encoding values a service's limits speak about. */
export interface ServiceEncoding {
  videoKbps: number;
  keyintSec: number;
  audioKbps: number;
}

/** Like OBS: the key frame interval is taken over, bitrates are only lowered to the service's maximum. */
export function withinService(now: ServiceEncoding, s: Pick<Service, 'keyintSec' | 'maxVideoKbps' | 'maxAudioKbps'>, audioChoices: readonly number[]): ServiceEncoding {
  const audioFits = audioChoices.filter((v) => v <= (s.maxAudioKbps || Infinity));
  return {
    videoKbps: s.maxVideoKbps ? Math.min(now.videoKbps, s.maxVideoKbps) : now.videoKbps,
    keyintSec: s.keyintSec || now.keyintSec,
    audioKbps: s.maxAudioKbps && now.audioKbps > s.maxAudioKbps && audioFits.length ? Math.max(...audioFits) : now.audioKbps,
  };
}

/**
 * OBS's service list (bundled file, no network): picking a server only fills the
 * server address field. No account, and the stream key is still typed by hand.
 */
export function ServicePicker({
  onPick,
  encoding,
  audioChoices = [],
  onApply,
}: {
  onPick: (url: string) => void;
  encoding?: ServiceEncoding;
  audioChoices?: readonly number[];
  onApply?: (next: ServiceEncoding) => void;
}) {
  const { bridge } = useApp();
  const t = useT();
  const [services, setServices] = useState<Service[]>([]);
  const [name, setName] = useState('');
  useEffect(() => {
    let alive = true;
    bridge
      .request<{ services: Service[] }>('service.list')
      .then((r) => alive && setServices([...r.services].sort((a, b) => Number(b.common) - Number(a.common) || a.name.localeCompare(b.name))))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [bridge]);
  const service = services.find((s) => s.name === name);
  const servers = service?.servers ?? [];
  const limits = service && (service.keyintSec || service.maxVideoKbps || service.maxAudioKbps) ? service : undefined;
  const next = limits && encoding ? withinService(encoding, limits, audioChoices) : undefined;
  const differs = !!next && !!encoding && (next.videoKbps !== encoding.videoKbps || next.keyintSec !== encoding.keyintSec || next.audioKbps !== encoding.audioKbps);
  if (services.length === 0) return null;
  return (
    <span className="cfg-row">
      <select
        value={name}
        aria-label={t('service.pick')}
        data-testid="service-select"
        onChange={(e) => {
          setName(e.target.value);
          const first = services.find((s) => s.name === e.target.value)?.servers[0];
          if (first) onPick(first.url);
        }}
      >
        <option value="">{t('service.pick')}</option>
        {services.map((s) => (
          <option key={s.name} value={s.name}>
            {s.name}
          </option>
        ))}
      </select>
      {servers.length > 1 && (
        <select aria-label={t('service.server')} data-testid="service-server" onChange={(e) => onPick(e.target.value)}>
          {servers.map((s) => (
            <option key={s.url} value={s.url}>
              {s.name}
            </option>
          ))}
        </select>
      )}
      {limits && encoding && (
        <span className="small muted" data-testid="service-limits">
          {t('service.limits', { video: limits.maxVideoKbps || '-', audio: limits.maxAudioKbps || '-', keyint: limits.keyintSec || '-' })}{' '}
          {differs ? (
            <button type="button" data-testid="service-apply" onClick={() => next && onApply?.(next)}>
              {t('service.apply')}
            </button>
          ) : (
            t('service.applied')
          )}
        </span>
      )}
    </span>
  );
}
