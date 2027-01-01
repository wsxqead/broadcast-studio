// UI state derived only from native responses and events.
// UI-only state (open dialogs, pending button clicks) lives in components.

import type {
  AppInfo,
  AudioChannel,
  AudioData,
  Capabilities,
  CloseRequest,
  ConfigSnapshot,
  DockList,
  EngineState,
  EditorState,
  EngineStats,
  EventName,
  EventPayloads,
  OutputInfo,
  ScenesData,
  ShutdownProgress,
  SourcesData,
  TransitionInfo,
  VideoInfo,
} from '../protocol/types';

export type HostStatus = 'connecting' | 'connected' | 'no_host';

export interface Notice {
  id: number;
  level: 'error' | 'info';
  text: string;
  at: number;
}

export interface AppState {
  host: HostStatus;
  info: AppInfo | null;
  engineReady: boolean;
  engineError: string;
  video: VideoInfo | null;
  capabilities: Capabilities | null;
  scenes: ScenesData | null;
  sources: SourcesData | null;
  audio: AudioChannel[];
  /** Global devices, monitoring device and device lists (Phase 5.4). */
  audioInfo: Omit<AudioData, 'channels'> | null;
  outputs: Record<string, OutputInfo>;
  outputOrder: string[];
  recording: OutputInfo | null;
  replay: OutputInfo | null;
  stats: EngineStats | null;
  closeRequest: CloseRequest | null;
  shutdown: ShutdownProgress | null;
  notices: Notice[];
  /** Settings, presets and profiles (host snapshot, Phase 5.1). */
  config: ConfigSnapshot | null;
  /** Preview editor: mode, selection, undo availability (host, Phase 5.3). */
  editor: EditorState | null;
  /** Scene transition (Phase 5.5). */
  transition: TransitionInfo | null;
  /** Browser docks of the active workspace (host, Phase 5.5). */
  docks: DockList | null;
}

export const initialState: AppState = {
  host: 'connecting',
  info: null,
  engineReady: false,
  engineError: '',
  video: null,
  capabilities: null,
  scenes: null,
  sources: null,
  audio: [],
  audioInfo: null,
  outputs: {},
  outputOrder: [],
  recording: null,
  replay: null,
  stats: null,
  closeRequest: null,
  shutdown: null,
  notices: [],
  config: null,
  editor: null,
  transition: null,
  docks: null,
};

export type Action =
  | { type: 'host'; status: HostStatus }
  | { type: 'info'; info: AppInfo }
  | { type: 'hydrate'; state: EngineState }
  | { type: 'sources'; sources: SourcesData }
  | { type: 'notice'; level: Notice['level']; text: string; at: number }
  | { type: 'dismissClose' }
  | { type: 'config'; config: ConfigSnapshot }
  | { type: 'docks'; docks: DockList }
  | { [E in EventName]: { type: 'event'; event: E; data: EventPayloads[E] } }[EventName];

/**
 * Merges an output update. Updates from an older session generation are
 * ignored (a late event of a previous start must not overwrite the current
 * session), same policy as the native side.
 */
export function mergeOutput(current: OutputInfo | undefined, next: OutputInfo): OutputInfo {
  if (current && next.session < current.session) return current;
  return { ...current, ...next };
}

/**
 * A full output list from the engine (engine state, output.stats) is the truth:
 * outputs not in it were removed, and an output whose session went DOWN was
 * rebuilt from its preset (Phase 5.1), so it replaces the old one.
 */
export function replaceOutputs(state: AppState, list: OutputInfo[]): Pick<AppState, 'outputs' | 'outputOrder'> {
  const outputs: Record<string, OutputInfo> = {};
  for (const o of list) {
    const cur = state.outputs[o.id];
    outputs[o.id] = cur && o.session >= cur.session ? mergeOutput(cur, o) : o;
  }
  return { outputs, outputOrder: list.map((o) => o.id) };
}

function replaceRecording(cur: OutputInfo | null, next: OutputInfo | undefined): OutputInfo | null {
  if (!next) return cur;
  return cur && next.session >= cur.session ? mergeOutput(cur, next) : next;
}

function audioInfo(a: AudioData): Omit<AudioData, 'channels'> {
  return { global: a.global, monitoringDevice: a.monitoringDevice, devices: a.devices };
}

let noticeId = 0;
function addNotice(state: AppState, level: Notice['level'], text: string, at: number): Notice[] {
  return [...state.notices.slice(-4), { id: ++noticeId, level, text, at }];
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'host':
      return { ...state, host: action.status };
    case 'info':
      return { ...state, info: action.info };
    case 'hydrate': {
      const s = action.state;
      const next: AppState = { ...state, engineReady: s.ready, engineError: s.error };
      if (!s.ready) return next;
      return {
        ...next,
        video: s.video ?? null,
        capabilities: s.capabilities ?? null,
        scenes: s.scenes ?? null,
        sources: s.sources ?? null,
        audio: s.audio?.channels ?? [],
        audioInfo: s.audio ? audioInfo(s.audio) : null,
        ...replaceOutputs(state, s.outputs?.outputs ?? []),
        recording: replaceRecording(state.recording, s.outputs?.recording),
        replay: replaceRecording(state.replay, s.outputs?.replay),
        editor: s.editor ?? state.editor,
        transition: s.transition ?? state.transition,
      };
    }
    case 'sources':
      return { ...state, sources: action.sources };
    case 'config':
      return { ...state, config: action.config };
    case 'docks':
      return { ...state, docks: action.docks };
    case 'notice':
      return { ...state, notices: addNotice(state, action.level, action.text, action.at) };
    case 'dismissClose':
      return { ...state, closeRequest: null };
    case 'event':
      return applyEvent(state, action);
  }
}

function applyEvent(state: AppState, a: Extract<Action, { type: 'event' }>): AppState {
  switch (a.event) {
    case 'engine.ready':
      return { ...state, engineReady: true, engineError: '' };
    case 'engine.error':
      return { ...state, engineReady: false, engineError: a.data.message };
    case 'engine.stats':
      return {
        ...state,
        stats: a.data,
        video: a.data.video,
        audio: a.data.audio?.channels ?? state.audio,
        audioInfo: a.data.audio ? audioInfo(a.data.audio) : state.audioInfo,
      };
    case 'scene.changed':
      return {
        ...state,
        scenes: {
          scenes: a.data.scenes,
          currentSceneId: a.data.currentSceneId,
          transitioning: a.data.transitioning,
          pendingSceneId: a.data.pendingSceneId,
          studio: a.data.studio,
          editPortraitSceneId: a.data.editPortraitSceneId,
        },
        sources: a.data.sources,
      };
    case 'source.changed': {
      if (!state.sources || state.sources.sceneId !== a.data.sceneId) return state;
      const items = state.sources.items.map((it) => (it.itemId === a.data.itemId ? { ...it, ...a.data } : it));
      return { ...state, sources: { ...state.sources, items } };
    }
    case 'audio.devicesChanged':
      return { ...state, audio: a.data.channels, audioInfo: audioInfo(a.data) };
    case 'filter.changed':
      return state; // the filter panel reads it directly (only while open)
    case 'dock.changed':
      return { ...state, docks: a.data };
    case 'transition.changed':
      return { ...state, transition: a.data };
    case 'update.state':
      return state; // UpdateDialog listens itself
    case 'hotkey.triggered':
      return state; // App runs the action
    case 'window.changed':
    case 'encoderTest.result':
    case 'bandwidthTest.result':
    case 'bandwidthTest.servers':
    case 'account.flextvPrepareFailed':
      return state; // read where shown (menu, setup wizard)
    case 'panel.window':
      return state; // App keeps the layout of detached panel windows
    case 'audio.changed':
      return { ...state, audio: state.audio.map((c) => (c.id === a.data.id ? a.data : c)) };
    case 'output.stateChanged': {
      // One output changed state: merge (older sessions ignored); unknown ids are added.
      const outputs = { ...state.outputs, [a.data.id]: mergeOutput(state.outputs[a.data.id], a.data) };
      const outputOrder = state.outputOrder.includes(a.data.id) ? state.outputOrder : [...state.outputOrder, a.data.id];
      return { ...state, outputs, outputOrder };
    }
    case 'output.stats': {
      return {
        ...state,
        ...replaceOutputs(state, a.data.outputs),
        recording: replaceRecording(state.recording, a.data.recording),
        replay: replaceRecording(state.replay, a.data.replay),
      };
    }
    case 'recording.stateChanged':
      return { ...state, recording: mergeOutput(state.recording ?? undefined, a.data) };
    case 'replay.stateChanged':
      return { ...state, replay: mergeOutput(state.replay ?? undefined, a.data) };
    case 'replay.saved':
    case 'recording.remuxed':
      return state; // a notice only (BroadcastBar)
    case 'output.error':
      return state; // shown through the output's lastError and a notice (see App)
    case 'config.changed':
      return { ...state, config: a.data };
    case 'editor.state':
      return { ...state, editor: a.data };
    case 'source.transformChanged':
      return state; // the transform panel reads it directly (only while open)
    case 'app.closeRequested':
      return { ...state, closeRequest: a.data };
    case 'app.shutdown':
      return { ...state, shutdown: a.data, closeRequest: null };
    case 'audio.level':
    case 'preview.detached':
    case 'preview.menu':
    case 'preview.pointer':
      return state; // high-rate data: handled outside the reducer
  }
}

/** Outputs counted as "on air" for the status bar. */
export function activeOutputCount(state: AppState): number {
  return state.outputOrder.filter((id) => {
    const s = state.outputs[id]?.state;
    return s === 'Streaming' || s === 'Reconnecting' || s === 'Connecting' || s === 'Starting';
  }).length;
}

/** Counts of the outputs by phase, for the always-visible broadcast controls (Phase 12). Derived only from engine state. */
export interface BroadcastSummary {
  total: number;
  streaming: number;
  connecting: number;
  reconnecting: number;
  stopping: number;
  failed: number;
  /** Outputs a "stop" would end: connecting, streaming or reconnecting. */
  active: number;
  /** Longest uptime among the outputs that are on air (the engine has no separate broadcast clock). */
  elapsedS: number;
}

export function broadcastSummary(state: AppState): BroadcastSummary {
  const r: BroadcastSummary = { total: state.outputOrder.length, streaming: 0, connecting: 0, reconnecting: 0, stopping: 0, failed: 0, active: 0, elapsedS: 0 };
  for (const id of state.outputOrder) {
    const o = state.outputs[id];
    if (!o) continue;
    switch (o.state) {
      case 'Streaming':
        r.streaming += 1;
        r.elapsedS = Math.max(r.elapsedS, o.uptimeS);
        break;
      case 'Starting':
      case 'Connecting':
        r.connecting += 1;
        break;
      case 'Reconnecting':
        r.reconnecting += 1;
        r.elapsedS = Math.max(r.elapsedS, o.uptimeS);
        break;
      case 'Stopping':
        r.stopping += 1;
        break;
      case 'Failed':
        r.failed += 1;
        break;
    }
  }
  r.active = r.streaming + r.connecting + r.reconnecting;
  return r;
}
