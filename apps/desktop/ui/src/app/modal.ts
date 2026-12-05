import { useEffect, useSyncExternalStore } from 'react';

/**
 * Open modal dialogs owned by components (Phase 5.2: add source, rename,
 * delete confirmation). A modal covers the window, so the native preview is
 * hidden while any is open (airspace, D-43). Floating panels that keep the
 * preview visible use occlusion rectangles instead (app/occlusion.ts).
 */
let open = 0;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((l) => l());
}

export function useModal(isOpen: boolean): void {
  useEffect(() => {
    if (!isOpen) return undefined;
    open += 1;
    notify();
    return () => {
      open -= 1;
      notify();
    };
  }, [isOpen]);
}

export function useAnyModalOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open > 0,
  );
}
