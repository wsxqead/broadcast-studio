import type { ReactNode } from 'react';

export function Panel({
  title,
  actions,
  children,
  className = '',
  bodyClassName = '',
}: {
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={`ui-panel ${className}`}>
      <header className="ui-panel__header">
        <span className="grow">{title}</span>
        {actions}
      </header>
      <div className={`ui-panel__body ${bodyClassName}`}>{children}</div>
    </section>
  );
}
