// TypeScript side of the UI <-> native protocol (version 1).
// Contract: apps/desktop/protocol/protocol.json (checked in protocol.test.ts).
// The native side (apps/desktop/native/src/protocol.cpp) checks the same file.

export const PROTOCOL_VERSION = 1;

export const COMMANDS = [
  'app.getInfo',
  'app.quit',
  'engine.getState',
  'scene.list',
  'scene.select',
  'source.list',
  'source.setVisible',
  'audio.list',
  'audio.setVolume',
  'audio.setMuted',
  'recording.start',
  'recording.stop',
  'output.list',
  'output.start',
  'output.stop',
  'output.startAll',
  'output.stopAll',
  'preview.setBounds',
  'diag.ping',
  'settings.get',
  'settings.set',
  'workspace.get',
  'workspace.save',
  'config.list',
  'config.create',
  'config.update',
  'config.rename',
  'config.duplicate',
  'config.delete',
  'profile.apply',
  'secret.set',
  'secret.clear',
  'config.export',
  'config.import',
  // Phase 5.2: scenes and sources
  'scene.create',
  'scene.remove',
  'scene.rename',
  'scene.duplicate',
  'scene.move',
  'source.types',
  'source.listAll',
  'source.create',
  'source.addExisting',
  'source.remove',
  'source.rename',
  'source.duplicate',
  'source.setLocked',
  'source.move',
  'source.getProperties',
  'source.setProperties',
  'source.pressButton',
  'dialog.openFile',
  'diag.log',
] as const;
export type Command = (typeof COMMANDS)[number];

export const EVENTS = [
  'engine.ready',
  'engine.error',
  'engine.stats',
  'scene.changed',
  'source.changed',
  'audio.changed',
  'audio.level',
  'recording.stateChanged',
  'output.stateChanged',
  'output.stats',
  'output.error',
  'preview.pointer',
  'app.closeRequested',
  'app.shutdown',
  'config.changed',
] as const;
export type EventName = (typeof EVENTS)[number];

export type ErrorCode =
  | 'bad_request'
  | 'unsupported_version'
  | 'unknown_command'
  | 'invalid_params'
  | 'not_ready'
  | 'rejected'
  | 'not_found'
  | 'internal'
  | 'timeout'
  | 'no_host';

// ---- data shapes (what the native side sends) ----

export type SessionState =
  | 'Idle'
  | 'Starting'
  | 'Connecting'
  | 'Streaming'
  | 'Reconnecting'
  | 'Stopping'
  | 'Failed';

export interface VideoInfo {
  baseWidth: number;
  baseHeight: number;
  outputWidth: number;
  outputHeight: number;
  fps: number;
}

export interface SceneInfo {
  id: string;
  name: string;
}

export interface ScenesData {
  scenes: SceneInfo[];
  currentSceneId: string;
}

export interface SceneItem {
  itemId: number;
  /** Application id of the source (shared by every item that shows it). */
  sourceId: string;
  name: string;
  type: string;
  typeName: string;
  visible: boolean;
  locked: boolean;
  hasAudio: boolean;
  /** A nested scene (scene source). */
  isScene: boolean;
  /** Scene items (in every scene) that show this source. */
  uses: number;
  /** Source size now (0 = no video yet, e.g. audio only or still loading). */
  width: number;
  height: number;
}

export interface SourcesData {
  sceneId: string;
  items: SceneItem[];
}

export interface AudioChannel {
  id: string;
  name: string;
  volumeDb: number;
  volumeMul: number;
  muted: boolean;
  active: boolean;
}

export interface AudioData {
  channels: AudioChannel[];
  devicesConnected: boolean;
}

export interface AudioLevel {
  id: string;
  magnitudeL: number;
  magnitudeR: number;
  peakL: number;
  peakR: number;
}

export interface OutputInfo {
  id: string;
  name: string;
  kind: 'rtmp' | 'record';
  session: number;
  state: SessionState;
  previousState?: SessionState;
  stateElapsedS: number;
  uptimeS: number;
  bytesTotal: number;
  kbps: number;
  frames: number;
  droppedFrames: number;
  congestion: number;
  reconnects: number;
  lastStopMs: number;
  lastError: string;
  videoEncoder: string;
  videoShared: boolean;
  audioShared: boolean;
  server?: string;
  profile?: string;
  path?: string;
}

export interface OutputsData {
  outputs: OutputInfo[];
  recording?: OutputInfo;
}

export interface Capabilities {
  browserSource: boolean;
  qtApplication: boolean;
  videoEncoder: string;
}

export interface EngineState {
  ready: boolean;
  error: string;
  video?: VideoInfo;
  scenes?: ScenesData;
  sources?: SourcesData;
  audio?: AudioData;
  outputs?: OutputsData;
  capabilities?: Capabilities;
}

export interface EngineStats {
  activeFps: number;
  frameTimeMs: number;
  laggedFrames: number;
  totalFrames: number;
  skippedFrames: number;
  video: VideoInfo;
  videoEncoder: string;
  audio?: AudioData;
}

export interface AppInfo {
  name: string;
  version: string;
  protocol: number;
  mode: 'dev' | 'static';
  qtApplication: boolean;
}

export interface ShutdownProgress {
  phase: 'stopping' | 'releasing';
  elapsedS: number;
  pending: { id: string; state: SessionState; stateElapsedS: number }[];
}

export interface CloseRequest {
  outputs: { id: string }[];
  recording: boolean;
}

export interface EventPayloads {
  'engine.ready': Record<string, never>;
  'engine.error': { message: string };
  'engine.stats': EngineStats;
  'scene.changed': ScenesData & { sources: SourcesData };
  'source.changed': SceneItem & { sceneId: string };
  'audio.changed': AudioChannel;
  'audio.level': { levels: AudioLevel[] };
  'recording.stateChanged': OutputInfo;
  'output.stateChanged': OutputInfo;
  'output.stats': OutputsData;
  'output.error': { id: string; session: number; message: string };
  /** x/y: canvas coordinates (-1 outside the video); viewX/viewY: CSS px inside the preview area. */
  'preview.pointer': { kind: string; button: number; inCanvas: boolean; x: number; y: number; viewX: number; viewY: number; forwardedToBrowser?: boolean };
  'app.closeRequested': CloseRequest;
  'app.shutdown': ShutdownProgress;
  'config.changed': ConfigSnapshot;
}

// ---- envelopes ----

export interface RequestMessage {
  v: number;
  type: 'req';
  id: number;
  cmd: Command;
  params: Record<string, unknown>;
}

export interface ResponseMessage {
  v: number;
  type: 'res';
  id: number;
  ok: boolean;
  result?: unknown;
  error?: { code: ErrorCode; message: string };
}

export interface EventMessage {
  v: number;
  type: 'evt';
  event: EventName;
  seq: number;
  data: unknown;
}

// ---- settings, presets and profiles (Phase 5.1, docs/26) ----

export const CONFIG_KINDS = ['profile', 'streamPreset', 'recordingPreset', 'audioPreset', 'sceneCollection', 'workspace'] as const;
export type ConfigKind = (typeof CONFIG_KINDS)[number];

export interface ConfigDoc {
  id: string;
  name: string;
  schema: ConfigKind;
  version: number;
  template?: string;
  createdAt?: string;
  updatedAt?: string;
}
export interface VideoEncoding {
  encoder: 'nvenc' | 'x264';
  width: number;
  height: number;
  fpsDivisor: number;
  bitrateKbps: number;
  keyintSec: number;
}
export interface ProfileDoc extends ConfigDoc {
  video: { baseWidth: number; baseHeight: number; fps: number };
  sceneCollectionId: string;
  outputs: { streamPresetId: string; enabled: boolean }[];
  recordingPresetId: string;
  audioPresetId: string;
}
export interface StreamPresetDoc extends ConfigDoc {
  service: { adapter: string; settings: { server: string } };
  video: VideoEncoding;
  audio: { bitrateKbps: number };
  reconnect: { enabled: boolean; retryDelaySec: number; maxRetries: number };
}
export interface RecordingPresetDoc extends ConfigDoc {
  fileNamePattern: string;
  container: 'mp4';
  video: VideoEncoding;
  audio: { bitrateKbps: number };
}
export interface AudioPresetDoc extends ConfigDoc {
  sampleRate: number;
  desktopDevice: string;
  micDevice: string;
}
export interface SceneCollectionDoc extends ConfigDoc {
  scenes: { id: string; name: string; items: unknown[] }[];
  sources: { id: string; name: string; type: string }[];
  currentSceneId?: string;
}
export interface ConfigSnapshot {
  activeProfileId: string;
  activeWorkspaceId: string;
  items: Record<ConfigKind, ConfigDoc[]>;
  readOnly: { kind: ConfigKind; id: string }[];
  /** Stream presets with a stored key (presence only; values never leave the host). */
  secrets: { id: string }[];
  recovered: { file: string; action: string; detail: string }[];
  settingsDir: string;
}
export interface LayoutData {
  left?: number;
  right?: number;
  bottom?: number;
  split?: number;
}
export interface WorkspaceData {
  layout?: LayoutData;
  previewEnabled?: boolean;
  /** True until the UI saved the workspace once (then localStorage values are migrated). */
  fresh: boolean;
}
export interface AppSettings {
  language: string;
  theme: string;
}

// ---- scenes and sources (Phase 5.2) ----

export type SourceCategory =
  | 'display'
  | 'window'
  | 'game'
  | 'camera'
  | 'image'
  | 'media'
  | 'text'
  | 'color'
  | 'browser'
  | 'scene'
  | 'audioInput'
  | 'audioOutput';

export interface SourceType {
  category: SourceCategory;
  /** Versioned libobs id ("scene" for nested scenes). */
  id: string;
  /** Plugin display name (libobs locale). */
  name: string;
  available: boolean;
  /** Listed, but created in a later phase (audio devices: Phase 5.4). */
  deferred: boolean;
  hasAudio: boolean;
  hasVideo: boolean;
}

export interface SourceSummary {
  id: string;
  name: string;
  type: string;
  typeName: string;
  isScene: boolean;
  hasAudio: boolean;
  uses: number;
}

interface PropBase {
  name: string;
  label: string;
  longDescription?: string;
  enabled: boolean;
}
export interface ListItem {
  label: string;
  value: string | number | boolean;
  disabled: boolean;
}
export interface FontValue {
  face: string;
  size: number;
  style: string;
  flags: number;
}
export type SourceProperty =
  | (PropBase & { type: 'bool'; value: boolean })
  | (PropBase & { type: 'int' | 'float'; value: number; min: number; max: number; step: number; slider: boolean; suffix: string })
  | (PropBase & {
      type: 'text';
      textType: 'default' | 'password' | 'multiline' | 'info';
      monospace: boolean;
      infoType?: 'normal' | 'warning' | 'error';
      value?: string;
      hasValue?: boolean;
    })
  | (PropBase & { type: 'path'; pathType: 'open' | 'save' | 'dir'; filter: string; defaultPath: string; value: string })
  | (PropBase & {
      type: 'list';
      comboType: 'list' | 'radio' | 'editable';
      format: 'int' | 'float' | 'string' | 'bool';
      items: ListItem[];
      value: string | number | boolean;
    })
  | (PropBase & { type: 'color' | 'colorAlpha'; value: number })
  | (PropBase & { type: 'font'; value: FontValue })
  | (PropBase & { type: 'button'; allowed: boolean })
  | (PropBase & { type: 'group'; checkable: boolean; value?: boolean; children: SourceProperty[] })
  | (PropBase & { type: 'unsupported'; kind: string });

export interface SourceProperties {
  sourceId: string;
  name: string;
  type: string;
  properties: SourceProperty[];
}
