import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'live' | 'warn' | 'ok' | 'info' | 'danger';

export function Badge({ tone = 'neutral', children, title }: { tone?: BadgeTone; children: ReactNode; title?: string }) {
  return (
    <span className={`ui-badge${tone === 'neutral' ? '' : ` ui-badge--${tone}`}`} title={title}>
      {children}
    </span>
  );
}
