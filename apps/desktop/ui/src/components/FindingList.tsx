import { useT, type MessageKey } from '../i18n';
import type { PresetFinding } from '../protocol/types';
import { Badge } from './ui/Badge';

const RANK = { error: 0, warn: 1, info: 2 } as const;

/** Findings from the host (preset.check, video.check, preflight.run), most severe first. */
export function FindingList({ findings, testId = 'findings' }: { findings: PresetFinding[]; testId?: string }) {
  const t = useT();
  if (findings.length === 0) return null;
  const sorted = [...findings].sort((a, b) => RANK[a.level] - RANK[b.level]);
  return (
    <ul className="platform-findings small" data-testid={testId}>
      {sorted.map((f, i) => (
        <li key={`${f.code}-${i}`} data-level={f.level} data-code={f.code}>
          <Badge tone={f.level === 'error' ? 'danger' : f.level === 'warn' ? 'warn' : undefined}>{t(`finding.level.${f.level}` as MessageKey)}</Badge>{' '}
          {t(`finding.${f.code}` as MessageKey, { a: f.a ?? '', b: f.b ?? '' })}
        </li>
      ))}
    </ul>
  );
}
