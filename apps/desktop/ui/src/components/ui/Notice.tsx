import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

export type NoticeTone = 'info' | 'ok' | 'warn' | 'danger';

const ICON: Record<NoticeTone, IconName> = { info: 'info', ok: 'check', warn: 'warning', danger: 'error' };

/**
 * Inline message (error / warning / info / success). Icon + text + tone stripe,
 * so it reads without colour. Errors use role=alert, the rest role=status.
 */
export function Notice({ tone = 'info', title, children, action }: { tone?: NoticeTone; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className={`ui-notice ui-notice--${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <Icon name={ICON[tone]} size={16} />
      <div className="ui-notice__text">
        {title && <strong>{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {action}
    </div>
  );
}
