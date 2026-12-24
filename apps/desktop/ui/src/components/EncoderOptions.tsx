import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { useT, type MessageKey } from '../i18n';
import type { EncoderProperties, RateControl, SourceProperty } from '../protocol/types';
import { Button } from './ui/Button';

/**
 * Further encoder settings (WP2). The list, limits and items come from the
 * encoder's own libobs properties (encoder.getProperties), so every encoder the
 * runtime registered gets its settings without a hand-written screen.
 */
export function useEncoderProperties(encoder: string, rateControl: RateControl, settings: Record<string, unknown> | undefined) {
  const { bridge } = useApp();
  const [desc, setDesc] = useState<EncoderProperties | null>(null);
  const chosen = JSON.stringify(settings ?? {});
  useEffect(() => {
    let live = true;
    bridge
      .request<EncoderProperties>('encoder.getProperties', { encoder, rateControl, settings: JSON.parse(chosen) as Record<string, unknown> })
      .then((r) => live && setDesc(r))
      .catch(() => live && setDesc(null)); // not available here: the basic fields stay
    return () => {
      live = false;
    };
  }, [bridge, encoder, rateControl, chosen]);
  return desc;
}

export function RateControlSelect({ value, desc, onChange }: { value: RateControl; desc: EncoderProperties | null; onChange: (v: RateControl) => void }) {
  const t = useT();
  const offered: RateControl[] = desc?.rateControls?.length ? desc.rateControls.map((r) => r.value) : ['cbr', 'vbr', 'cqp'];
  return (
    <select value={value} data-testid="rate-control" onChange={(e) => onChange(e.target.value as RateControl)}>
      {(offered.includes(value) ? offered : [...offered, value]).map((v) => (
        <option key={v} value={v}>
          {t(`rec.rc.${v}` as MessageKey)}
        </option>
      ))}
    </select>
  );
}

const flat = (list: SourceProperty[]): SourceProperty[] => list.flatMap((p) => (p.type === 'group' ? flat(p.children) : [p]));

export function EncoderAdvanced({
  desc,
  settings,
  onChange,
}: {
  desc: EncoderProperties | null;
  settings: Record<string, unknown> | undefined;
  onChange: (settings: Record<string, unknown>) => void;
}) {
  const t = useT();
  if (!desc?.properties?.length) return null;
  const set = (name: string, value: unknown) => onChange({ ...settings, [name]: value });
  const field = (p: SourceProperty) => {
    const value = settings && p.name in settings ? settings[p.name] : 'value' in p ? p.value : undefined;
    const label = <span className="cfg-field__label small muted">{p.label || p.name}</span>;
    const common = { disabled: !p.enabled, 'data-testid': `enc-${p.name}` };
    if (p.type === 'bool')
      return (
        <label className="prop--inline small" key={p.name}>
          <input type="checkbox" checked={Boolean(value)} onChange={(e) => set(p.name, e.target.checked)} {...common} />
          {p.label || p.name}
        </label>
      );
    if (p.type === 'int' || p.type === 'float')
      return (
        <label className="cfg-field" key={p.name}>
          {label}
          <input
            type="number"
            min={p.min}
            max={p.max}
            step={p.step || 1}
            value={Number(value ?? 0)}
            onChange={(e) => {
              const n = p.type === 'int' ? Math.round(Number(e.target.value)) : Number(e.target.value);
              if (Number.isFinite(n) && n >= p.min && n <= p.max) set(p.name, n);
            }}
            {...common}
          />
        </label>
      );
    if (p.type === 'list')
      return (
        <label className="cfg-field" key={p.name}>
          {label}
          <select value={String(value ?? '')} onChange={(e) => set(p.name, p.format === 'string' ? e.target.value : Number(e.target.value))} {...common}>
            {p.items.map((i) => (
              <option key={String(i.value)} value={String(i.value)} disabled={i.disabled}>
                {i.label}
              </option>
            ))}
          </select>
        </label>
      );
    if (p.type === 'text' && p.textType !== 'info' && p.textType !== 'password')
      return (
        <label className="cfg-field" key={p.name}>
          {label}
          <input type="text" spellCheck={false} maxLength={512} value={String(value ?? '')} onChange={(e) => set(p.name, e.target.value)} {...common} />
        </label>
      );
    return null;
  };
  return (
    <details className="cfg-advanced" data-testid="encoder-advanced">
      <summary className="small">{t('enc.advanced')}</summary>
      <p className="small muted">{t('enc.advancedHint')}</p>
      {flat(desc.properties).map(field)}
      <Button small data-testid="enc-reset" onClick={() => onChange({})}>
        {t('enc.reset')}
      </Button>
    </details>
  );
}
