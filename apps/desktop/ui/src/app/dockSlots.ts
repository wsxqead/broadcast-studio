// Where the docked browser docks go (Phase 5.5). Each dock column registers
// the element that reserves a dock's page area; DockBoundsSync sends their
// rectangles to the host, which moves the native dock windows there (the
// page is not HTML in this WebView: it is another WebView2 above it, like
// the preview, so floating menus are cut out of it the same way).

import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react';

const slots = new Map<string, HTMLElement>();
const listeners = new Set<() => void>();
let version = 0;

function publish() {
  version += 1;
  listeners.forEach((l) => l());
}

export function dockSlots(): ReadonlyMap<string, HTMLElement> {
  return slots;
}

export function subscribeDockSlots(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Changes whenever a slot is added or removed (for effects that observe the elements). */
export function useDockSlotsVersion(): number {
  return useSyncExternalStore(subscribeDockSlots, () => version);
}

export function useDockSlot(id: string, ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    slots.set(id, el);
    publish();
    return () => {
      if (slots.get(id) === el) {
        slots.delete(id);
        publish();
      }
    };
  }, [id, ref]);
}
