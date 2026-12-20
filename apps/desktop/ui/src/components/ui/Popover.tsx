import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { PREVIEW_POINTER_DOWN, useOcclusion } from '../../app/occlusion';

/**
 * Opaque, flat panel anchored below a trigger element (no shadow, blur or
 * transform: it may overlap the native preview, which cuts out its rectangle).
 * Closes on outside press, Escape, preview press and window blur.
 */
export function Popover({
  anchor,
  onClose,
  label,
  children,
  placement = 'below',
  className = '',
}: {
  /** Element the popover hangs from (its rectangle is read when it opens). */
  anchor: HTMLElement | null;
  onClose: () => void;
  label: string;
  children: ReactNode;
  /** `right`: same on the right side of a rail. `left`: beside the nearest `[data-popover-edge]` ancestor (a side rail), top aligned to the anchor. */
  placement?: 'below' | 'left' | 'right';
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;
    const a = anchor.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (placement === 'right') {
      const edge = anchor.closest<HTMLElement>('[data-popover-edge]')?.getBoundingClientRect() ?? a;
      el.style.left = `${Math.min(window.innerWidth - r.width, edge.right + 4)}px`;
      el.style.top = `${Math.max(0, Math.min(a.top, window.innerHeight - r.height - 4))}px`;
      return;
    }
    if (placement === 'left') {
      const edge = anchor.closest<HTMLElement>('[data-popover-edge]')?.getBoundingClientRect() ?? a;
      el.style.left = `${Math.max(0, edge.left - r.width - 4)}px`;
      el.style.top = `${Math.max(0, Math.min(a.top, window.innerHeight - r.height - 4))}px`;
      return;
    }
    el.style.left = `${Math.max(0, Math.min(a.left, window.innerWidth - r.width))}px`;
    const below = a.bottom + 2;
    el.style.top = `${below + r.height > window.innerHeight ? Math.max(0, a.top - r.height - 2) : below}px`;
  }, [anchor, placement]);
  useOcclusion(ref, true);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current && !ref.current.contains(t) && !anchor?.contains(t)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener(PREVIEW_POINTER_DOWN, onClose);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener(PREVIEW_POINTER_DOWN, onClose);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onClose);
    };
  }, [anchor, onClose]);
  return (
    <div className={`ui-popover${className ? ` ${className}` : ''}`} role="dialog" aria-label={label} ref={ref} data-testid="popover">
      {children}
    </div>
  );
}
