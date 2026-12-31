import { PlatformMark } from './PlatformMark';
import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { useT, type MessageKey, platformText } from '../i18n';
import type { PlatformInfo, PresetFinding } from '../protocol/types';
import { Badge } from './ui/Badge';

/**
 * Platform selection and pre-start checks of a stream destination (Phase 6,
 * D-69). The catalog and the findings come from the host (platform adapters);
 * the UI only renders them. Nothing here depends on a particular platform.
 */
let catalog: PlatformInfo[] | null = null; // static for the life of the host: fetched once
export function usePlatforms(): PlatformInfo[] {
  const { bridge } = useApp();
  const [list, setList] = useState<PlatformInfo[]>(catalog ?? []);
  useEffect(() => {
    if (catalog) return;
    let alive = true;
    bridge
      .request<{ platforms: PlatformInfo[] }>('platform.list')
      .then((r) => {
        catalog = r.platforms;
        if (alive) setList(r.platforms);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [bridge]);
  return list;
}

export function PlatformSelect({ adapter, onChange }: { adapter: string; onChange: (id: string) => void }) {
  const t = useT();
  const platforms = usePlatforms();
  const cur = platforms.find((p) => p.id === adapter);
  return (
    <>
      <span className="platform-select">
        <PlatformMark adapter={adapter} />
        <select value={adapter} onChange={(e) => onChange(e.target.value)} data-testid="platform-select">
          {platforms.length === 0 && <option value={adapter}>{adapter}</option>}
          {platforms.map((p) => (
            <option key={p.id} value={p.id}>
              {platformText(t, 'name', p.id, p.name)}
              {p.verified ? '' : ` (${t('platform.unverified')})`}
            </option>
          ))}
        </select>
      </span>
      {cur && (
        <div className="small muted platform-note" data-testid="platform-note">
          {cur.verified ? <Badge tone="ok">{t('platform.verified', { d: cur.checked })}</Badge> : <Badge tone="warn">{t('platform.unverified')}</Badge>}{' '}
          {platformText(t, 'note', cur.id, cur.note)}
          {cur.source && <div className="mono">{cur.source}</div>}
        </div>
      )}
    </>
  );
}

/** Findings for the draft (or stored) preset; re-checked shortly after every edit. */
export function PresetFindings({ presetId, draft, refreshKey }: { presetId: string; draft: Record<string, unknown> | null; refreshKey: string }) {
  const { bridge } = useApp();
  const t = useT();
  const [findings, setFindings] = useState<PresetFinding[]>([]);
  const draftJson = draft ? JSON.stringify(draft) : '';
  useEffect(() => {
    let alive = true;
    const h = setTimeout(() => {
      const data = draftJson ? (JSON.parse(draftJson) as Record<string, unknown>) : undefined;
      bridge
        .request<{ findings: PresetFinding[] }>('preset.check', data ? { id: presetId, data } : { id: presetId })
        .then((r) => alive && setFindings(r.findings))
        .catch(() => alive && setFindings([]));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(h);
    };
  }, [bridge, presetId, draftJson, refreshKey]);
  if (findings.length === 0) return null;
  const rank = { error: 0, warn: 1, info: 2 } as const;
  const sorted = [...findings].sort((a, b) => rank[a.level] - rank[b.level]);
  return (
    <ul className="platform-findings small" data-testid="preset-findings">
      {sorted.map((f, i) => (
        <li key={`${f.code}-${i}`} data-level={f.level} data-code={f.code}>
          <Badge tone={f.level === 'error' ? 'danger' : f.level === 'warn' ? 'warn' : undefined}>{t(`finding.level.${f.level}` as MessageKey)}</Badge>{' '}
          {t(`finding.${f.code}` as MessageKey, { a: f.a ?? '', b: f.b ?? '' })}
        </li>
      ))}
    </ul>
  );
}
