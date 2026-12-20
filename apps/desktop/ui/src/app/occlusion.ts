// Floating UI (menus, context menus, tooltips, popovers) registers its
// on-screen rectangle here. PreviewArea sends the rectangles that overlap the
// preview to the host, which cuts them out of the native preview window
// (window region), so the HTML stays visible above the GPU preview.
// Background: the native preview is a child HWND drawn above all WebView2
// content in its area ("airspace"); CSS z-index cannot change that (docs/25).

import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react';

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const rects = new Map<number, Rect>();
const listeners = new Set<() => void>();
let snapshot: Rect[] = [];
let nextId = 1;

function publish() {
  snapshot = [...rects.values()];
  listeners.forEach((l) => l());
}

export function setOcclusion(id: number, rect: Rect | null): void {
  if (rect) rects.set(id, rect);
  else if (!rects.delete(id)) return;
  publish();
}

/** An id for a component that moves its rectangle itself and calls setOcclusion (e.g. the feature guide card). */
export function newOcclusionId(): number {
  return nextId++;
}

export function getOcclusions(): Rect[] {
  return snapshot;
}

export function subscribeOcclusions(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOcclusions(): Rect[] {
  return useSyncExternalStore(subscribeOcclusions, getOcclusions);
}

/** Parts of `rects` inside `bounds` (both in viewport CSS px); empty parts are dropped. */
export function clipRects(rects: readonly Rect[], bounds: Rect): Rect[] {
  const out: Rect[] = [];
  for (const r of rects) {
    const x1 = Math.max(r.x, bounds.x);
    const y1 = Math.max(r.y, bounds.y);
    const x2 = Math.min(r.x + r.width, bounds.x + bounds.width);
    const y2 = Math.min(r.y + r.height, bounds.y + bounds.height);
    if (x2 > x1 && y2 > y1) out.push({ x: x1, y: y1, width: x2 - x1, height: y2 - y1 });
  }
  return out;
}

/**
 * Registers the element's rectangle while `active` (and follows its size).
 * Runs in a layout effect: the rectangle is known before the browser paints.
 */
export function useOcclusion(ref: RefObject<HTMLElement | null>, active: boolean): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const id = nextId++;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setOcclusion(id, { x: r.left, y: r.top, width: r.width, height: r.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
      setOcclusion(id, null);
    };
  }, [ref, active]);
}

/** DOM event fired on `window` when the native preview is pressed (it never gets DOM mouse events): closes menus. */
export const PREVIEW_POINTER_DOWN = 'bs:previewpointerdown';
