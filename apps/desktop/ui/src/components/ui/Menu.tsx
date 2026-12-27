import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { PREVIEW_POINTER_DOWN, useOcclusion } from '../../app/occlusion';
import { Icon } from './Icon';

export interface MenuItem {
  label: string;
  onSelect: () => void;
  checked?: boolean;
  disabled?: boolean;
  /** Draws a separator line above this item. */
  separator?: boolean;
}

/** Closes on a mouse press outside `ref`, on Escape and when the window loses focus. */
function useDismiss(ref: React.RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener(PREVIEW_POINTER_DOWN, close); // presses on the native preview never reach the DOM
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener(PREVIEW_POINTER_DOWN, close);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
    };
  }, [ref, open, close]);
}

function MenuList({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  return (
    <>
      {items.map((it) => (
        <button
          key={it.label}
          type="button"
          role={it.checked === undefined ? 'menuitem' : 'menuitemradio'}
          aria-checked={it.checked}
          disabled={it.disabled}
          className={`ui-menu__item${it.separator ? ' ui-menu__item--separated' : ''}`}
          onClick={() => {
            onClose();
            it.onSelect();
          }}
        >
          <span className="ui-menu__check" aria-hidden>
            {it.checked ? <Icon name="check" size={14} /> : null}
          </span>
          {it.label}
        </button>
      ))}
    </>
  );
}

/** Drop-down menu of the top bar. */
export function Menu({
  label,
  items,
  open,
  onOpenChange,
  title,
  align = 'start',
}: {
  title?: string;
  /** `end`: the list's right edge meets the trigger's (menus at the right end of a bar). */
  align?: 'start' | 'end';
  label: ReactNode;
  items: MenuItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useDismiss(ref, open, () => onOpenChange(false));
  useOcclusion(listRef, open); // keeps the list visible above the native preview
  return (
    <div className="ui-menu" ref={ref}>
      <button type="button" className="ui-menu__trigger" title={title} aria-expanded={open} onClick={() => onOpenChange(!open)}>
        {label}
      </button>
      {open && (
        <div className={`ui-menu__list${align === 'end' ? ' ui-menu__list--end' : ''}`} role="menu" ref={listRef} data-testid="menu-list">
          <MenuList items={items} onClose={() => onOpenChange(false)} />
        </div>
      )}
    </div>
  );
}

/**
 * A menu under its button that is not clipped by the box the button sits in (a dock header and a panel
 * body cut off an ordinary drop-down).
 */
export function ButtonMenu({ label, title, items, testId }: { label: ReactNode; title?: string; items: MenuItem[]; testId?: string }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  return (
    <span className="ui-menu">
      <button
        type="button"
        className="ui-menu__trigger"
        title={title}
        aria-haspopup="menu"
        aria-expanded={!!at}
        data-testid={testId}
        onMouseDown={(e) => e.stopPropagation()} // the outside-press dismissal must not close it first
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setAt(at ? null : { x: r.left, y: r.bottom + 2 });
        }}
      >
        {label}
      </button>
      {at && <ContextMenu x={at.x} y={at.y} items={items} onClose={() => setAt(null)} />}
    </span>
  );
}

/** Menu at a point (viewport CSS px), e.g. a right click; kept inside the window. */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, true, onClose);
  // Position before paint and before the occlusion rectangle is measured.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(0, Math.min(x, window.innerWidth - r.width))}px`;
    el.style.top = `${Math.max(0, Math.min(y, window.innerHeight - r.height))}px`;
  }, [x, y]);
  useOcclusion(ref, true);
  return (
    <div className="ui-menu__list ui-menu__list--context" role="menu" ref={ref} data-testid="context-menu">
      <MenuList items={items} onClose={onClose} />
    </div>
  );
}
