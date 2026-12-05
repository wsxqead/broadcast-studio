import { useRef } from 'react';

/** Called when a drag starts; returns the function that applies a drag distance (CSS px). */
export type DragStart = (handle: HTMLElement) => (delta: number) => void;

/**
 * Drag handle between panels. onDragStart measures what it needs and returns
 * a function that applies the total pointer movement since the drag began.
 * Double click resets, arrow keys move by a step. Pointer capture keeps the
 * drag going while the pointer is over the native preview window.
 */
export function Splitter({
  orientation,
  label,
  className = '',
  onDragStart,
  onReset,
}: {
  /** 'vertical': a vertical bar that resizes columns; 'horizontal': resizes rows. */
  orientation: 'vertical' | 'horizontal';
  label: string;
  className?: string;
  onDragStart: DragStart;
  onReset: () => void;
}) {
  const drag = useRef<{ origin: number; apply: (delta: number) => void } | null>(null);
  const pos = (e: React.PointerEvent) => (orientation === 'vertical' ? e.clientX : e.clientY);
  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      tabIndex={0}
      className={`ui-splitter ui-splitter--${orientation} ${className}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { origin: pos(e), apply: onDragStart(e.currentTarget) };
      }}
      onPointerMove={(e) => {
        drag.current?.apply(pos(e) - drag.current.origin);
      }}
      onPointerUp={(e) => {
        if (!drag.current) return;
        drag.current = null;
        e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const back = orientation === 'vertical' ? 'ArrowLeft' : 'ArrowUp';
        const fwd = orientation === 'vertical' ? 'ArrowRight' : 'ArrowDown';
        if (e.key === back) onDragStart(e.currentTarget)(-16);
        else if (e.key === fwd) onDragStart(e.currentTarget)(16);
      }}
    />
  );
}
