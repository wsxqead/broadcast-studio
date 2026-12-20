import type { ReactNode } from 'react';

/**
 * Compact list row: leading slot (icon/avatar/state), title + optional sub line,
 * status and trailing actions. Built so the broadcast-target list can become a
 * compact channel list or an icon-first list later (Phase 12) by changing only
 * the slots, not the row.
 */
export function ListRow({
  leading,
  title,
  sub,
  status,
  actions,
  selected,
  onClick,
  tone,
  ...rest
}: {
  leading?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  status?: ReactNode;
  actions?: ReactNode;
  selected?: boolean;
  onClick?: () => void;
  /** Left stripe by state, in addition to the status text/icon. */
  tone?: 'live' | 'warn' | 'danger';
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'title' | 'onClick'>) {
  return (
    <div
      className={`ui-row${selected ? ' is-selected' : ''}${onClick ? ' is-clickable' : ''}${tone ? ` ui-row--${tone}` : ''}`}
      aria-current={selected || undefined}
      onClick={onClick}
      {...rest}
    >
      {leading && <span className="ui-row__leading">{leading}</span>}
      <span className="ui-row__main">
        <span className="ui-row__title">{title}</span>
        {sub && <span className="ui-row__sub">{sub}</span>}
      </span>
      {status && <span className="ui-row__status">{status}</span>}
      {actions && <span className="ui-row__actions">{actions}</span>}
    </div>
  );
}
