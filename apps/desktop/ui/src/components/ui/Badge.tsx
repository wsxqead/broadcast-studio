import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export type BadgeTone = 'neutral' | 'live' | 'warn' | 'ok' | 'info' | 'danger';

/** Every tone has its own glyph, so state is never carried by colour alone. */
const TONE_ICON: Record<BadgeTone, IconName | null> = {
  neutral: null,
  live: 'live',
  warn: 'warning',
  ok: 'check',
  info: 'info',
  danger: 'error',
};

export function Badge({ tone = 'neutral', children, title }: { tone?: BadgeTone; children: ReactNode; title?: string }) {
  const icon = TONE_ICON[tone];
  return (
    <span className={`ui-badge${tone === 'neutral' ? '' : ` ui-badge--${tone}`}`} title={title}>
      {icon && <Icon name={icon} size={12} />}
      {children}
    </span>
  );
}
