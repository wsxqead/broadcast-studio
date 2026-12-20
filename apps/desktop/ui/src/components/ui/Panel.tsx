import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * Set by a dock group (Phase 15): the group's header shows the panel title as a
 * tab, so the panel itself only sends its actions into the header's slot.
 */
export const PanelFrameContext = createContext<{ slot: HTMLElement | null } | null>(null);

export function Panel({
  title,
  actions,
  headerExtra,
  children,
  className = '',
  bodyClassName = '',
}: {
  title: ReactNode;
  actions?: ReactNode;
  /** Extra header content next to the title (docked: shown beside the tabs). */
  headerExtra?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  const frame = useContext(PanelFrameContext);
  if (frame) {
    return (
      <section className={`ui-panel ui-panel--docked ${className}`}>
        {frame.slot && createPortal(<>{headerExtra}{actions}</>, frame.slot)}
        <div className={`ui-panel__body ${bodyClassName}`}>{children}</div>
      </section>
    );
  }
  return (
    <section className={`ui-panel ${className}`}>
      <header className="ui-panel__header">
        <span className="grow">{title}</span>
        {headerExtra}
        {actions}
      </header>
      <div className={`ui-panel__body ${bodyClassName}`}>{children}</div>
    </section>
  );
}
