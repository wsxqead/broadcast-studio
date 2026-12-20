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
}: {
  /** Element the popover hangs from (its rectangle is read when it opens). */
  anchor: HTMLElement | null;
  onClose: () => void;
  label: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !anchor) return;
    const a = anchor.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(0, Math.min(a.left, window.innerWidth - r.width))}px`;
    const below = a.bottom + 2;
    el.style.top = `${below + r.height > window.innerHeight ? Math.max(0, a.top - r.height - 2) : below}px`;
  }, [anchor]);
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
    <div className="ui-popover" role="dialog" aria-label={label} ref={ref} data-testid="popover">
      {children}
    </div>
  );
}
