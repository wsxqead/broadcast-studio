import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useModal } from '../../app/modal';

const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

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
  const box = useRef<HTMLDivElement>(null);
  // Keyboard: the focus moves into the dialog (not onto a button, so Enter does
  // nothing by accident), Tab stays inside and the focus returns afterwards.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    if (box.current && !box.current.contains(document.activeElement)) box.current.focus();
    return () => before?.focus?.();
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab' || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const at = document.activeElement;
    if (e.shiftKey ? at === first || at === box.current : at === last) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  };
  return (
    <div className="ui-dialog-backdrop">
      <div className={`ui-dialog ${className}`} role="dialog" aria-modal="true" tabIndex={-1} ref={box} onKeyDown={onKeyDown}>
        <div className="ui-dialog__title">{title}</div>
        <div className="ui-dialog__body">{children}</div>
        <div className="ui-dialog__actions">{actions}</div>
      </div>
    </div>
  );
}
