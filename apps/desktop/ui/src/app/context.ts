import { createContext, useContext, type Dispatch } from 'react';
import type { Bridge } from '../protocol/bridge';
import type { Command, ConfigKind } from '../protocol/types';
import type { Action, AppState } from '../state/store';
import type { Actions } from './actions';

export interface AppContextValue {
  bridge: Bridge;
  state: AppState;
  dispatch: Dispatch<Action>;
  /** Sends a command; on failure adds a notice and resolves false. Never shows success by itself. */
  run: (cmd: Command, params?: Record<string, unknown>) => Promise<boolean>;
  /** Typed user intents (scene select, output start, audio ...) over `run`; see app/actions.ts. */
  actions: Actions;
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
  /** Opens the numeric transform panel of a scene item (Phase 5.3). */
  editTransform: (sceneId: string, itemId: number) => void;
  /** Advanced audio properties (all mixer channels; `focus` highlights one), Phase 5.4. */
  openAudioAdvanced: (focus?: string) => void;
  /** Filters of a source or mixer channel (floating panel): audio (5.4) and video (5.5). */
  openFilters: (sourceId: string) => void;
  /** Browser dock manager (Phase 5.5), optionally at one dock. */
  openDocks: (id?: string) => void;
  /** Keyboard shortcut settings (Phase 5.5). */
  openHotkeys: () => void;
  openUpdate: () => void;
  /** Phase 13: platform-picker flow for a new channel, and the pre-broadcast check. */
  openChannelAdd: () => void;
  openPreflight: () => void;
  /** Phase 16: recent recordings (open file / show in Explorer / open folder). */
  openRecordings: () => void;
}

export const AppContext = createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const v = useContext(AppContext);
  if (!v) throw new Error('AppContext missing');
  return v;
}
