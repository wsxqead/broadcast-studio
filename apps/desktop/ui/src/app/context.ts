import { createContext, useContext, type Dispatch } from 'react';
import type { Bridge } from '../protocol/bridge';
import type { Command, ConfigKind } from '../protocol/types';
import type { Action, AppState } from '../state/store';

export interface AppContextValue {
  bridge: Bridge;
  state: AppState;
  dispatch: Dispatch<Action>;
  /** Sends a command; on failure adds a notice and resolves false. Never shows success by itself. */
  run: (cmd: Command, params?: Record<string, unknown>) => Promise<boolean>;
  /** A modal dialog covers the window: the native preview is hidden (airspace). */
  overlayOpen: boolean;
  /** User switch "preview on/off" (rendering of the preview only; program output is unaffected). */
  previewEnabled: boolean;
  setPreviewEnabled: (on: boolean) => void;
  /** Opens the profiles & presets manager (optionally at an item). */
  openConfig: (kind: ConfigKind, id?: string) => void;
  /**
   * Opens the properties panel of a source. `created`: the item was just
   * added, so "cancel" removes it again (Phase 5.2).
   */
  editSource: (sourceId: string, created?: { sceneId: string; itemId: number }) => void;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const v = useContext(AppContext);
  if (!v) throw new Error('AppContext missing');
  return v;
}
