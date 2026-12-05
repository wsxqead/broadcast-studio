import type { ReactNode } from 'react';
import { useModal } from '../../app/modal';

export function Dialog({
  title,
  children,
  actions,
  className = '',
}: {
  title: ReactNode;
  children: ReactNode;
  actions: ReactNode;
  className?: string;
}) {
  useModal(true); // covers the window: the native preview is hidden meanwhile
  return (
    <div className="ui-dialog-backdrop">
      <div className={`ui-dialog ${className}`} role="dialog" aria-modal="true">
        <div className="ui-dialog__title">{title}</div>
        <div className="ui-dialog__body">{children}</div>
        <div className="ui-dialog__actions">{actions}</div>
      </div>
    </div>
  );
}
