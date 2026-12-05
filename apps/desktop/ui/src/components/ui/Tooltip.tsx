import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useOcclusion } from '../../app/occlusion';

/**
 * HTML tooltip shown below its anchor after a short hover. Unlike the native
 * `title` tooltip it follows the theme tokens, and it registers its rectangle
 * so it stays visible where it overlaps the native preview.
 */
export function Tooltip({ text, children }: { text: string; children: ReactNode }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const timer = useRef(0);
  const tipRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el || !anchor) return;
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(0, Math.min(anchor.left, window.innerWidth - r.width))}px`;
    el.style.top = `${Math.min(anchor.bottom + 4, window.innerHeight - r.height)}px`;
  }, [anchor]);
  useOcclusion(tipRef, anchor !== null);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const show = (target: HTMLElement) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setAnchor(target.getBoundingClientRect()), 500);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setAnchor(null);
  };
  return (
    <span className="ui-tooltip__anchor" onMouseEnter={(e) => show(e.currentTarget)} onMouseLeave={hide} onMouseDown={hide}>
      {children}
      {anchor && (
        <div className="ui-tooltip" role="tooltip" ref={tipRef} data-testid="tooltip">
          {text}
        </div>
      )}
    </span>
  );
}
