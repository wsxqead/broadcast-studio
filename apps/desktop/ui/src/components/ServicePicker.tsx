import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { useT } from '../i18n';

interface Service {
  name: string;
  common: boolean;
  servers: { name: string; url: string }[];
}

/**
 * OBS's service list (bundled file, no network): picking a server only fills the
 * server address field. No account, and the stream key is still typed by hand.
 */
export function ServicePicker({ onPick }: { onPick: (url: string) => void }) {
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
  const servers = services.find((s) => s.name === name)?.servers ?? [];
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
    </span>
  );
}
