// Panel sizes changed by the user with the splitters. This is UI-only
// "workspace" state (see docs/26: 작업 공간): it lives in the WebView's
// localStorage for now and moves to the host's settings files in Phase 5.1.
// A missing value means "use the design token default" (theme/tokens.css).

import { useCallback, useState } from 'react';

export interface LayoutPrefs {
  left?: number; // px, scenes/sources column
  right?: number; // px, outputs/controls column
  bottom?: number; // px, mixer/controls row
  split?: number; // 0..1, share of the scenes panel in the left column
  dockLeft?: number; // px, browser dock column on the left (Phase 5.5)
  dockRight?: number; // px, browser dock column on the right
}
export type LayoutKey = keyof LayoutPrefs;

const KEY = 'ui.layout.v1';

/** Allowed ranges. Behaviour limits of the layout, not visual design values. */
export const LAYOUT_LIMITS: Record<LayoutKey, readonly [number, number]> = {
  left: [180, 480],
  right: [300, 560],
  bottom: [150, 420],
  split: [0.15, 0.85],
  dockLeft: [200, 900],
  dockRight: [200, 900],
};

export function clampLayout(key: LayoutKey, value: number): number {
  const [lo, hi] = LAYOUT_LIMITS[key];
  return Math.min(hi, Math.max(lo, value));
}

/** Keeps only known keys with finite numbers, clamped (stored data may be old or edited). */
export function sanitizeLayout(raw: unknown): LayoutPrefs {
  const out: LayoutPrefs = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of Object.keys(LAYOUT_LIMITS) as LayoutKey[]) {
    const v = (raw as Record<string, unknown>)[key];
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = clampLayout(key, v);
  }
  return out;
}

function load(): LayoutPrefs {
  try {
    return sanitizeLayout(JSON.parse(window.localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return {}; // damaged value: defaults
  }
}

export function useLayoutPrefs() {
  const [prefs, setPrefs] = useState<LayoutPrefs>(load);
  const update = useCallback((key: LayoutKey, value: number | undefined) => {
    setPrefs((p) => {
      const next = { ...p };
      if (value === undefined) delete next[key];
      else next[key] = clampLayout(key, value);
      window.localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  // Values from the host workspace (startup). Kept in localStorage too for the first paint.
  const replace = useCallback((next: LayoutPrefs) => {
    const clean = sanitizeLayout(next);
    window.localStorage.setItem(KEY, JSON.stringify(clean));
    setPrefs(clean);
  }, []);
  const reset = useCallback(() => {
    window.localStorage.removeItem(KEY);
    setPrefs({});
  }, []);
  return { prefs, update, replace, reset };
}
