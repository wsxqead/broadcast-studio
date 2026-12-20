// UI state of the docking workspace (Phase 15): the current layout (React state,
// first paint from localStorage, the host's workspace document is the truth),
// the drag-in-progress flag (the native preview hides while a panel is dragged
// so drop markers can be drawn over its area) and the context shared by the
// dock components.

import { createContext, useCallback, useContext, useState, useSyncExternalStore } from 'react';
import { defaultLayout, parseDockLayout, serializeDockLayout, type DockLayout, type PanelId } from './dockLayout';

const KEY = 'ui.dockLayout.v1';

function load(): DockLayout {
  try {
    return parseDockLayout(window.localStorage.getItem(KEY)) ?? defaultLayout();
  } catch {
    return defaultLayout();
  }
}

export function useDockLayout() {
  const [layout, setLayout] = useState<DockLayout>(load);
  const update = useCallback((fn: (l: DockLayout) => DockLayout) => {
    setLayout((cur) => {
      const next = fn(cur);
      if (next !== cur) {
        try {
          window.localStorage.setItem(KEY, serializeDockLayout(next));
        } catch {
          // storage full or blocked: the host copy is the truth anyway
        }
      }
      return next;
    });
  }, []);
  /** Stored value from the host workspace (startup, workspace switch). Damaged data = default layout; `ok` tells which. */
  const replace = useCallback((next: DockLayout | null) => {
    const l = next ?? defaultLayout();
    try {
      window.localStorage.setItem(KEY, serializeDockLayout(l));
    } catch {
      // see above
    }
    setLayout(l);
    return next !== null;
  }, []);
  return { layout, update, replace };
}

// ------------------------------------------------------------------ drag flag

let dragging = false;
const listeners = new Set<() => void>();
export function setPanelDragging(on: boolean): void {
  if (dragging === on) return;
  dragging = on;
  listeners.forEach((l) => l());
}
/** True while a panel tab is being dragged. */
export function usePanelDragging(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => dragging,
  );
}

// ------------------------------------------------------------------ context

export interface DockContextValue {
  layout: DockLayout;
  update: (fn: (l: DockLayout) => DockLayout) => void;
  toggle: (p: PanelId) => void;
  detach: (p: PanelId) => void;
  redock: (p: PanelId) => void;
  /** Panel window mode (a detached panel's own window): no dragging, no tab strip. */
  windowMode: boolean;
}
export const DockContext = createContext<DockContextValue | null>(null);
export function useDock(): DockContextValue {
  const v = useContext(DockContext);
  if (!v) throw new Error('DockContext missing');
  return v;
}
/** Optional variant for components that also render outside the dock (tests, design showcase). */
export function useDockOptional(): DockContextValue | null {
  return useContext(DockContext);
}
