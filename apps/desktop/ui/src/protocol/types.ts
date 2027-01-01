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
  'preview.detach',
  'preview.showMenu',
  'preview.zoom',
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
  'scene.removeMany',
  'scene.rename',
  'scene.duplicate',
  'scene.createPortrait',
  'scene.linkPortrait',
  'scene.editPortrait',
  'scene.move',
  'source.types',
  'source.listAll',
  'source.create',
  'source.addExisting',
  'source.addFiles',
  'source.remove',
  'source.rename',
  'source.duplicate',
  'source.group',
  'source.ungroup',
  'source.moveToGroup',
  'source.removeFromGroup',
  'source.setBlend',
  'source.setDeinterlace',
  'source.setItemExtras',
  'source.removeMany',
  'source.moveMany',
  'scene.setTransition',
  'source.missingFiles',
  'source.relinkFile',
  'source.relinkFolder',
  'source.copy',
  'source.paste',
  'source.pasteTransform',
  'source.copyFilters',
  'source.pasteFilters',
  'source.setLocked',
  'source.move',
  'source.getProperties',
  'source.setProperties',
  'source.pressButton',
  'dialog.openFile',
  'diag.log',
  // Phase 5.3: preview editor
  'editor.set',
  'editor.select',
  'editor.undo',
  'editor.redo',
  'source.getTransform',
  'source.setTransform',
  'source.transformAction',
  'diag.previewInput',
  'diag.resizeWindow',
  'diag.checkBoxes',
  // Phase 5.4: audio devices, advanced audio, filters, recording folder check
  'audio.devices',
  'audio.setAdvanced',
  'filter.list',
  'filter.add',
  'filter.remove',
  'filter.update',
  'filter.preview',
  'recording.check',
  'recording.pause',
  'recording.resume',
  'recording.split',
  'recording.addChapter',
  'recording.remuxPick',
  'recording.remux',
  'replay.start',
  'replay.stop',
  'replay.save',
  'transition.getProperties',
  'transition.setProperties',
  'source.media',
  'source.mediaControl',
  'encoder.getProperties',
  'instance.list',
  'instance.create',
  'instance.launch',
  'instance.rename',
  'instance.delete',
  // Phase 16: recording files
  'recording.list',
  'recording.open',
  'recording.reveal',
  'recording.openFolder',
  // Phase 5.5: browser docks, workspaces, transitions, keyboard shortcuts
  'dock.list',
  'dock.create',
  'dock.update',
  'dock.remove',
  'dock.duplicate',
  'dock.navigate',
  'dock.setBounds',
  'dock.clearData',
  'dock.diag',
  'workspace.switch',
  'transition.list',
  'transition.set',
  'transition.add',
  'transition.rename',
  'transition.remove',
  'transition.setQuick',
  'hotkey.get',
  'hotkey.set',
  'custom.get',
  'custom.save',
  'custom.setKey',
  'custom.start',
  'custom.stop',
  'diag.readLog',
  'diag.openLogFolder',
  'platform.list',
  'service.list',
  'virtualcam.get',
  'virtualcam.start',
  'virtualcam.stop',
  'virtualcam.set',
  'screenshot.take',
  'collab.get',
  'collab.set',
  'collab.server',
  'collab.api',
  'collab.guest',
  'collab.feed',
  'collab.sourceState',
  'account.get',
  'account.setClient',
  'account.connect',
  'account.cancel',
  'account.disconnect',
  'account.broadcasts',
  'account.setBroadcast',
  'account.apply',
  'account.flextvGet',
  'account.flextvConnect',
  'account.flextvDisconnect',
  'account.flextvProfile',
  'account.flextvApply',
  'account.linkGet',
  'account.linkSetClient',
  'account.linkConnect',
  'account.linkDisconnect',
  'account.linkApply',
  'account.linkTitle',
  'account.linkSetTitle',
  'projector.open',
  'projector.close',
  'projector.list',
  'diag.export',
  'plugin.list',
  'plugin.add',
  'plugin.remove',
  'websocket.get',
  'websocket.set',
  'websocket.setPassword',
  'script.setPython',
  'script.list',
  'script.add',
  'script.remove',
  'script.reload',
  'script.getProperties',
  'script.setProperties',
  'script.pressButton',
  'preset.check',
  'video.check',
  'preflight.run',
  'studio.get',
  'studio.set',
  'studio.setPreview',
  'studio.transition',
  'studio.tbar',
  'obs.scan',
  'obs.preview',
  'obs.import',
  'hotkey.engineList',
  'hotkey.engineTrigger',
  'switcher.get',
  'switcher.set',
  'plugin.setEnabled',
  'frontend.tools',
  'frontend.runTool',
  'update.getState',
  'update.check',
  'update.download',
  'update.cancel',
  'update.apply',
  'diag.crashInfo',
  'diag.openCrashFolder',
  'diag.ackCrash',
  // Phase 15: detached panel windows
  'panel.open',
  'panel.close',
  'panel.dock',
  'panel.list',
  // WP2 bundle 4: window options, statistics, encoder trial
  'window.get',
  'window.fullscreen',
  'stats.get',
  'encoderTest.start',
  'bandwidthTest.start',
  'bandwidthTest.cancel',
  'bandwidthTest.servers',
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
  'replay.stateChanged',
  'replay.saved',
  'recording.remuxed',
  'output.stateChanged',
  'output.stats',
  'output.error',
  'preview.pointer',
  'preview.detached',
  'preview.menu',
  'app.closeRequested',
  'app.shutdown',
  'config.changed',
  'editor.state',
  'source.transformChanged',
  'audio.devicesChanged',
  'filter.changed',
  'dock.changed',
  'transition.changed',
  'hotkey.triggered',
  'update.state',
  'panel.window',
  'window.changed',
  'encoderTest.result',
  'bandwidthTest.result',
  'bandwidthTest.servers',
  'account.flextvPrepareFailed',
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

/** OBS settings import (Phase 6.2): candidates found in an OBS folder (read only listing). */
export interface ObsScan {
  /** 'reason|detail' when nothing usable was found. */
  error: string;
  profiles: { key: string; name: string }[];
  collections: { key: string; name: string }[];
}
export interface ObsReportEntry {
  area: 'profile' | 'video' | 'encoder' | 'audio' | 'recording' | 'service' | 'transition' | 'scene' | 'source' | 'filter' | 'media' | 'device' | 'plugin' | 'hotkey';
  /** ok = converted, partial = converted with a change, unsupported = left out, manual = the user sets it up. */
  status: 'ok' | 'partial' | 'unsupported' | 'manual';
  item: string;
  /** 'code' or 'code|detail'. */
  note: string;
}
export interface ObsImportResult {
  summary: { profile: boolean; collection: boolean; scenes: number; sources: number; ok: number; partial: number; unsupported: number; manual: number; truncated: boolean };
  entries: ObsReportEntry[];
  profileError: string;
  collectionError: string;
  profileName: string;
  collectionName: string;
  /** Only from obs.import: the new items (never applied automatically). */
  profileId?: string;
  collectionId?: string;
  hotkeysAdded?: number;
  docksAdded?: number;
}

export interface SceneInfo {
  id: string;
  name: string;
  portrait?: boolean;
  portraitSceneId?: string;
  /** The scene's own transition (missing = the collection's). */
  transition?: string;
  transitionMs?: number;
}

export interface ScenesData {
  scenes: SceneInfo[];
  currentSceneId: string;
  /** A scene transition is running (Phase 5.5). */
  transitioning?: boolean;
  /** Scene asked for during the running transition; started when it ends ('' = none). */
  editPortraitSceneId?: string;
  pendingSceneId?: string;
  /** Studio mode (Phase 6.1): Preview/Program state, read back from the engine. */
  studio?: StudioState;
}

/**
 * Studio mode (Phase 6.1). Program = what every output and the recording get;
 * Preview = the scene being prepared (the editor and the source list work on it).
 */
export interface StudioState {
  enabled: boolean;
  /** '' when studio mode is off. */
  previewSceneId: string;
  programSceneId: string;
  /** After a transition Preview becomes the previous Program scene. */
  swap: boolean;
  /** Position of the T-bar while it drives a transition, else -1. */
  tbar: number;
  /** Program gets a private copy of the scene (optionally with copies of its sources). */
  duplicate: boolean;
  duplicateSources: boolean;
  /** Preview above Program. */
  vertical: boolean;
  /** Edits of the Preview scene's items reach Program (Preview is Program, or nested in it). */
  live: boolean;
  /** Inputs both scenes show: their properties, filters and audio are one object. */
  sharedCount: number;
  shared: { name: string }[];
}

/** Scene transition (Phase 5.5): saved in the scene collection. */
export interface TransitionTypeInfo {
  id: string;
  name: string;
  /** Ignores the duration (cut). */
  fixed: boolean;
  available: boolean;
}
export interface TransitionInfo {
  type: string;
  durationMs: number;
  minDurationMs: number;
  maxDurationMs: number;
  types: TransitionTypeInfo[];
  /** Further transitions of a type (id "type#n"); wherever a type id is taken these ids are too. */
  instances: { id: string; name: string; type: string }[];
  /** The studio's quick transition buttons. */
  quick: { type: string; durationMs: number }[];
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
  /** WP2: a group; its items are in `children` and their commands name `sourceId` as the scene. */
  isGroup?: boolean;
  children?: SceneItem[];
  blendMode?: string;
  showTransition?: string;
  hideTransition?: string;
  transitionMs?: number;
  color?: string;
  deinterlaceMode?: string;
  deinterlaceFieldOrder?: string;
  blendMethod?: string;
  scaleFilter?: string;
  isScene: boolean;
  /** Scene items (in every scene) that show this source. */
  uses: number;
  /** Source size now (0 = no video yet, e.g. audio only or still loading). */
  width: number;
  height: number;
}

/**
 * Preview scene editor (Phase 5.3). `edit`: clicks on the preview select and
 * move sources; `interact`: clicks go to the browser source under the pointer.
 * itemId 0 = nothing selected (always an item of the program scene).
 */
export type EditorMode = 'edit' | 'interact';
export type PreviewScale = 'window' | 'canvas' | 'output';

export interface EditorState {
  mode: EditorMode;
  snap: boolean;
  sceneId: string;
  itemId: number;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string;
  redoLabel: string;
  /** Snapping targets and distance, preview-only guides, and further selected items. */
  snapDistance: number;
  snapScreen: boolean;
  snapCenter: boolean;
  snapSources: boolean;
  safeAreas: boolean;
  spacing: boolean;
  also: { itemId: number }[];
}

export interface ItemCrop {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Placement of a source in one scene (read back from libobs). Canvas pixels unless noted. */
export interface ItemTransform {
  sceneId: string;
  itemId: number;
  name: string;
  /** Position of the alignment point (top-left unless the stored alignment says otherwise). */
  x: number;
  y: number;
  /** Negative = flipped. */
  scaleX: number;
  scaleY: number;
  /** Degrees, clockwise. */
  rot: number;
  /** Size of the item box (after crop and scale). */
  width: number;
  height: number;
  /** Source size in its own pixels (0 = no video yet). */
  sourceWidth: number;
  sourceHeight: number;
  /** Source pixels cut off each edge. */
  crop: ItemCrop;
  alignment: number;
  boundsType: number;
  boundsWidth: number;
  boundsHeight: number;
  boundsAlignment: number;
  cropToBounds: boolean;
  flipH: boolean;
  flipV: boolean;
  locked: boolean;
  visible: boolean;
}

export const TRANSFORM_ACTIONS = [
  'fit',
  'fill',
  'stretch',
  'center',
  'centerH',
  'centerV',
  'flipH',
  'flipV',
  'rotateCw',
  'rotateCcw',
  'reset',
] as const;
export type TransformAction = (typeof TRANSFORM_ACTIONS)[number];

export interface SourcesData {
  sceneId: string;
  items: SceneItem[];
  canPaste?: boolean;
}

/** Device of a WASAPI audio source (Phase 5.4). status from the host's device list (every 3 s). */
export interface AudioChannelDevice {
  id: string;
  /** Windows name now ('' when not found). */
  name: string;
  status: 'ok' | 'not_found';
}

export const GLOBAL_SLOTS = ['desktop', 'desktop2', 'mic', 'mic2', 'mic3', 'mic4'] as const;
export type GlobalSlot = (typeof GLOBAL_SLOTS)[number];

export interface AudioChannel {
  id: string;
  name: string;
  /** The global slot of the audio preset, '' for scene sources. */
  role: '' | GlobalSlot;
  sourceType: string;
  volumeDb: number;
  volumeMul: number;
  muted: boolean;
  active: boolean;
  monitoring: boolean;
  mono: boolean;
  /** 0 = left, 0.5 = center, 1 = right. */
  balance: number;
  syncOffsetMs: number;
  tracks: { track: number }[];
  filters: number;
  device?: AudioChannelDevice;
}

export interface AudioDevice {
  id: string;
  name: string;
}
export interface AudioDevices {
  inputs: AudioDevice[];
  outputs: AudioDevice[];
  monitoring: AudioDevice[];
  processCapture: boolean;
  monitoringAvailable: boolean;
}

export interface AudioData {
  channels: AudioChannel[];
  /** Devices of the global channels ('disabled' = nothing opened). */
  global: { desktop: string; mic: string };
  monitoringDevice: string;
  devices: AudioDevices;
}

export const AUDIO_TRACKS = [1, 2, 3, 4, 5, 6] as const;
export const SYNC_OFFSET_MIN_MS = -950;
export const SYNC_OFFSET_MAX_MS = 20000;

export type FilterKind = 'audio' | 'video';
export interface FilterInfo {
  name: string;
  type: string;
  typeName: string;
  enabled: boolean;
  supported: boolean;
  /** '' for a type outside the allow-list (Phase 5.5). */
  kind?: FilterKind | '';
}
export interface FilterType {
  id: string;
  name: string;
  available: boolean;
  kind?: FilterKind;
}
export interface FilterList {
  sourceId: string;
  sourceName?: string;
  filters: FilterInfo[];
  types?: FilterType[];
}

/** recording.check result. freeBytes/totalBytes are -1 when unknown. */
export interface FolderCheck {
  folder: string;
  absolute: boolean;
  exists: boolean;
  writable: boolean;
  freeBytes: number;
  totalBytes: number;
  isDefault?: boolean;
  defaultFolder?: string;
}

/** recording.list result (Phase 16): video files of the recording folder, newest first. */
export interface RecordingFile {
  name: string;
  size: number;
  modifiedMs: number;
  /** Being written right now. */
  active: boolean;
}
export interface RecordingFiles {
  folder: string;
  exists: boolean;
  more: boolean;
  items: RecordingFile[];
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
  kind: 'rtmp' | 'record' | 'replay';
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
  /** WP2: recording only */
  paused?: boolean;
  canPause?: boolean;
  pauseDivided?: boolean;
  split?: boolean;
  fileCount?: number;
  /** WP2: replay buffer only */
  seconds?: number;
  lastReplay?: string;
  saved?: number;
  /** WP2: streams only, seconds of stream delay */
  delaySec?: number;
  lastError: string;
  /** Phase 13: reconnect progress and a coarse error class (libobs stop code). */
  reconnectAttempt: number;
  retryMax: number;
  stopCode: number;
  errorKind: string;
  videoEncoder: string;
  videoShared: boolean;
  audioShared: boolean;
  server?: string;
  profile?: string;
  path?: string;
  /** Recording (Phase 5.4). */
  format?: RecordFormat;
  folder?: string;
  audioTracks?: number;
  encoderName?: string;
}

export interface OutputsData {
  outputs: OutputInfo[];
  recording?: OutputInfo;
  replay?: OutputInfo;
}

export interface EncoderCapability {
  kind: VideoEncoderKind;
  id: string;
  name: string;
}
export interface Capabilities {
  browserSource: boolean;
  /** Why the browser component's own background requests could not be turned off; "" when they are off. */
  browserBlockError?: '' | 'not_loaded' | 'not_found';
  qtApplication: boolean;
  safeMode?: boolean;
  videoEncoder: string;
  /** Video encoders the runtime registered (Phase 5.4). */
  videoEncoders?: EncoderCapability[];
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
  editor?: EditorState;
  transition?: TransitionInfo;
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
  safeMode?: boolean;
  /** Phase 7: installed copy (has an install manifest) and where the user data lives. */
  installed?: boolean;
  channel?: string;
  /** WP2: name of the named instance ("" or absent = default). */
  instance?: string;
  /** Previous run ended without a clean exit, or left crash dumps the user has not looked at yet. */
  crash?: CrashInfo;
}

export interface CrashInfo {
  unclean: boolean;
  dumps: number;
  folder: string;
}

export type UpdateStateName =
  | 'idle' | 'checking' | 'upToDate' | 'available' | 'downloading' | 'verifying' | 'ready' | 'applying' | 'error';

export interface UpdateState {
  state: UpdateStateName;
  currentVersion: string;
  latestVersion: string;
  notes: string[];
  size: number;
  downloaded: number;
  /** Stable machine-readable reason when state = 'error' (see docs/35 §6). */
  errorCode: string;
  errorDetail: string;
  /** Empty: updating is possible now. Otherwise why not (busy-streaming, busy-recording, not-installed). */
  blockedReason: string;
  serverConfigured: boolean;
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
  'replay.stateChanged': OutputInfo;
  'replay.saved': { name: string };
  'recording.remuxed': { name: string; output: string; ok: boolean };
  'output.stateChanged': OutputInfo;
  'output.stats': OutputsData;
  'output.error': { id: string; session: number; message: string };
  /** x/y: canvas coordinates (-1 outside the video); viewX/viewY: CSS px inside the preview area. */
  'preview.pointer': { kind: string; button: number; inCanvas: boolean; x: number; y: number; viewX: number; viewY: number; forwardedToBrowser?: boolean };
  'preview.detached': { detached: boolean };
  'preview.menu': { id: string };
  'app.closeRequested': CloseRequest;
  'app.shutdown': ShutdownProgress;
  'config.changed': ConfigSnapshot;
  'editor.state': EditorState;
  'source.transformChanged': ItemTransform;
  'audio.devicesChanged': AudioData;
  'filter.changed': FilterList;
  'dock.changed': DockList;
  'transition.changed': TransitionInfo;
  'hotkey.triggered': { action: HotkeyAction; arg: string; source: 'global' | 'preview' };
  'update.state': UpdateState;
  /** A panel window opened, was moved/resized by the user, or was closed by its close button (docks the panel back). Physical screen pixels. */
  'panel.window': { panel: string; state: 'opened' | 'moved' | 'closed'; x: number; y: number; width: number; height: number };
  'window.changed': WindowState;
  'encoderTest.result': EncoderTestResult;
  'bandwidthTest.result': BandwidthTestResult;
  'bandwidthTest.servers': { servers: IngestServer[] };
  'account.flextvPrepareFailed': { reason: string };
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
  /** WP2: 'vertical' sends a second picture of Program in this preset's size. Missing = main canvas. */
  canvas?: 'main' | 'vertical';
  verticalFit?: 'fill' | 'fit';
  /** fill only: which part of the width stays, 0 (left) to 100 (right) */
  verticalPosition?: number;
  /** H.264 encoders (streams); the hardware ones exist only where the runtime registered them. */
  encoder: 'nvenc' | 'x264' | 'qsv' | 'amf';
  rateControl?: RateControl;
  cqLevel?: number;
  /** WP2: further settings of the encoder (encoder.getProperties). */
  settings?: Record<string, unknown>;
  width: number;
  height: number;
  fpsDivisor: number;
  scaleFilter?: 'bicubic' | 'bilinear' | 'lanczos' | 'area';
  bitrateKbps: number;
  keyintSec: number;
  /** WHIP simulcast: 1 (off) to 4 pictures. */
  simulcastLayers?: number;
  /** Phase 13: 'own' = this destination keeps its own encoder instead of sharing. */
  encoderMode?: 'shared' | 'own';
}
export interface ProfileDoc extends ConfigDoc {
  /** outputWidth/outputHeight absent = same as the canvas (Phase 13). */
  video: {
    baseWidth: number;
    baseHeight: number;
    outputWidth?: number;
    outputHeight?: number;
    /** Numerator; the rate is fps / fpsDen. */
    fps: number;
    fpsDen?: number;
    scaleFilter?: 'bicubic' | 'bilinear' | 'lanczos' | 'area';
    colorFormat?: string;
    colorSpace?: string;
    colorRange?: 'partial' | 'full';
    sdrWhite?: number;
    hdrPeak?: number;
    aspectLock?: boolean;
  };
  sceneCollectionId: string;
  outputs: { streamPresetId: string; enabled: boolean }[];
  recordingPresetId: string;
  audioPresetId: string;
}
/** Platform adapter catalog entry (Phase 6, D-69). */
export interface PlatformInfo {
  id: string;
  name: string;
  verified: boolean;
  source: string;
  checked: string;
  note: string;
  /** Phase 13: only values read from an official page; 0 / '' = not verified. */
  serverHint: string;
  protocols: string;
  maxFps: number;
  maxHeight: number;
  keyintRecSec: number;
  audioMaxKbps: number;
  account: 'none' | 'needs-app' | 'unknown';
}
export interface PresetFinding {
  level: 'error' | 'warn' | 'info';
  code: string;
  a?: string;
  b?: string;
}
export interface StreamPresetDoc extends ConfigDoc {
  service: { adapter: string; settings: { server: string; username?: string } };
  video: VideoEncoding;
  /** track: mixer track sent to this destination (1-6, Phase 5.4; missing = 1). */
  audio: { bitrateKbps: number; track?: number; vodTrack?: number };
  reconnect: { enabled: boolean; retryDelaySec: number; maxRetries: number };
  /** WP2: stream delay; sec 0 = off */
  delay?: { sec: number; preserve: boolean };
  /** WP2: OBS's advanced network options. Dynamic bitrate applies only with the channel's own encoder. */
  network?: { dynamicBitrate?: boolean; lowLatency?: boolean; ipFamily?: '' | 'IPv4' | 'IPv6'; bindIp?: string };
}
export const RECORD_FORMATS = ['mkv', 'mp4', 'fragmented_mp4', 'mov', 'fragmented_mov', 'flv', 'mpegts', 'hls'] as const;
export type RecordFormat = (typeof RECORD_FORMATS)[number];
export type VideoEncoderKind = 'nvenc' | 'hevc' | 'av1' | 'x264' | 'qsv' | 'qsv_hevc' | 'qsv_av1' | 'amf' | 'amf_hevc' | 'amf_av1' | 'svt_av1' | 'aom_av1';
export type RateControl = 'cbr' | 'vbr' | 'cqp' | 'cqvbr' | 'lossless' | 'abr';
export interface EncoderProperties {
  properties: SourceProperty[];
  rateControls: { value: RateControl }[];
}
export interface RecordingVideo extends Omit<VideoEncoding, 'encoder'> {
  encoder: VideoEncoderKind;
}
export interface RecordingPresetDoc extends ConfigDoc {
  fileNamePattern: string;
  /** WP2 */
  split?: { enabled: boolean; minutes: number; sizeMb: number };
  autoRemux?: boolean;
  replay?: { seconds: number; maxMb: number };
  /** Missing in Phase 5.1 files = 'mp4' (hybrid MP4). */
  container?: RecordFormat;
  /** 'stream': video encoding of streamPresetId (the running encoder is shared). */
  encoderMode?: 'own' | 'stream';
  /** WP2: never share an encoder with a stream, so the recording can be paused while streaming. */
  separateEncoder?: boolean;
  streamPresetId?: string;
  video: RecordingVideo;
  audio: { bitrateKbps: number; codec?: 'aac' | 'opus' | 'flac' | 'alac' | 'pcm' | 'pcm24' | 'pcm32f'; tracks?: { track: number }[] };
}
export interface AudioPresetDoc extends ConfigDoc {
  sampleRate: number;
  /** 'disabled' | 'default' | WASAPI endpoint id. */
  desktopDevice: string;
  micDevice: string;
  desktop2Device?: string;
  mic2Device?: string;
  mic3Device?: string;
  mic4Device?: string;
  monitoringDevice?: string;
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
  /** Channels with a saved account password or SRT passphrase. */
  passwords?: { id: string }[];
  recovered: { file: string; action: string; detail: string }[];
  settingsDir: string;
}
export interface LayoutData {
  left?: number;
  right?: number;
  bottom?: number;
  split?: number;
  /** Browser dock columns (Phase 5.5). */
  dockLeft?: number;
  dockRight?: number;
}
export interface WorkspaceData {
  layout?: LayoutData;
  /** Phase 15: the docking layout as JSON text (validated by the UI; absent in older workspaces). */
  dockLayout?: string;
  previewEnabled?: boolean;
  previewEditMode?: EditorMode;
  previewSnap?: boolean;
  previewSnapScreen?: boolean;
  previewSnapCenter?: boolean;
  previewSnapSources?: boolean;
  previewSafeAreas?: boolean;
  previewSpacing?: boolean;
  previewSnapDistance?: number;
  previewScale?: PreviewScale;
  /** True until the UI saved the workspace once (then localStorage values are migrated). */
  fresh: boolean;
}
/** stats.get: what the event stream does not carry. */
export interface ProcessStats {
  cpuPercent: number;
  cpuReady: boolean;
  memoryMB: number;
  diskFreeMB: number;
  recordingFolder: string;
  encodedFrames: number;
  targetFps: number;
}
export interface WindowState {
  fullscreen: boolean;
  alwaysOnTop: boolean;
  hideFromCapture: boolean;
  captureExclusionSupported: boolean;
}
export interface IngestServer {
  name: string;
  url: string;
  /** TCP connect time; -1 = no answer. */
  ms: number;
}

export interface BandwidthTestResult {
  ok: boolean;
  targetKbps: number;
  measuredKbps?: number;
  droppedFrames?: number;
  totalFrames?: number;
  verdict?: 'ok' | 'limited' | 'unclear';
  suggestedKbps?: number;
  error?: 'connect' | 'lost' | 'aborted';
}

export interface EncoderTestResult {
  aborted?: boolean;
  width: number;
  height: number;
  fps: number;
  bitrateKbps: number;
  seconds: number;
  results: { id: string; ok: boolean; error: string; frames: number; skippedFrames: number; laggedFrames: number; cpuPercent: number }[];
}
export interface AppSettings {
  /** HK-03: when shortcuts work, by whether one of this program's windows has the focus. */
  hotkeyFocus?: 'always' | 'offInFocus' | 'offOutOfFocus';
  processPriority?: string;
  textScale?: string;
  density?: string;
  highContrast?: boolean;
  colorAssist?: boolean;
  alwaysOnTop?: boolean;
  hideFromCapture?: boolean;
  /** Off (default): the stop-streaming shortcut needs two presses. */
  hotkeyStopSingle?: boolean;
  language: string;
  theme: string;
  /** '' = default folder (Phase 5.4). */
  recordingFolder?: string;
  /** Phase 14: '' = existing user (no welcome), pending | later | done = first-run welcome state. */
  onboarding?: '' | 'pending' | 'later' | 'done';
  /** The feature guide was finished or skipped once. */
  guideSeen?: boolean;
  /** Around streaming and recording: start along with the first stream, ask first, stop after N minutes. */
  trayEnabled?: boolean;
  trayMinimize?: boolean;
  trayStart?: boolean;
  safeModeNext?: boolean;
  autoRecord?: boolean;
  autoReplay?: boolean;
  confirmStreamStart?: boolean;
  confirmStreamStop?: boolean;
  streamTimerMinutes?: number;
  recordTimerMinutes?: number;
  /** Audio engine, applied at the next start. */
  audioSampleRate?: number;
  audioSpeakers?: string;
  audioLowLatency?: boolean;
  audioNoDucking?: boolean;
  /** Mixer meters and layout. */
  meterTruePeak?: boolean;
  meterDecay?: 'fast' | 'medium' | 'slow';
  mixerVertical?: boolean;
  mixerChannels?: { id: string; name?: string; hidden?: boolean }[];
}

// ---- scenes and sources (Phase 5.2) ----

export type SourceCategory =
  | 'display'
  | 'window'
  | 'game'
  | 'plugin'
  | 'camera'
  | 'image'
  | 'media'
  | 'text'
  | 'color'
  | 'browser'
  | 'scene'
  | 'audioInput'
  | 'audioOutput'
  | 'audioProcess'
  | 'slideshow'
  | 'playlist'
  | 'decklink'
  | 'aja';

export interface SourceType {
  category: SourceCategory;
  /** Versioned libobs id ("scene" for nested scenes). */
  id: string;
  /** Plugin display name (libobs locale). */
  name: string;
  available: boolean;
  /** Listed, but created in a later phase (none since Phase 5.4). */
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
  | (PropBase & { type: 'editableList'; listType: 'strings' | 'files' | 'files_and_urls'; filter: string; defaultPath: string; value: { value: string }[] })
  | (PropBase & { type: 'unsupported'; kind: string });

export interface SourceProperties {
  sourceId: string;
  name: string;
  type: string;
  properties: SourceProperty[];
}

// ---- browser docks (Phase 5.5) ----

export type DockStorage = 'shared' | 'isolated';
export type DockHiddenPolicy = 'keep' | 'unload';
export type DockSide = 'left' | 'right';
export type DockStatus = 'idle' | 'creating' | 'loading' | 'loaded' | 'failed' | 'crashed' | 'unloaded';
export interface DockInfo {
  id: string;
  name: string;
  url: string;
  storage: DockStorage;
  hiddenPolicy: DockHiddenPolicy;
  side: DockSide;
  visible: boolean;
  muted: boolean;
  floating: boolean;
  /** Relative height in its column. */
  size: number;
  status: DockStatus;
  /** Navigation error key (cannot_connect, certificate, http_404, renderer_exited, ...). */
  error: string;
  httpStatus: number;
  title: string;
  currentUrl: string;
  canGoBack: boolean;
  canGoForward: boolean;
  audioPlaying: boolean;
  /** A WebView exists (the page is loaded or loading). */
  live: boolean;
  /** Last blocked action: scheme | download | popup | permission | certificate | external. */
  blocked: string;
  blockedCount: number;
  dataClears: number;
  /** Web messages that reached the host from this dock (dropped; expected 0). */
  messagesDropped: number;
}
export interface DockList {
  docks: DockInfo[];
  environment: 'ready' | 'creating' | 'failed' | 'none';
  environmentError: string;
  maxDocks: number;
}

// ---- keyboard shortcuts (Phase 5.5) ----

export const HOTKEY_ACTIONS = ['stream.start', 'stream.stop', 'record.start', 'record.stop', 'scene.select', 'audio.toggleMute', 'preview.toggle', 'studio.toggle', 'studio.transition', 'record.pause', 'record.unpause', 'record.split', 'replay.start', 'replay.stop', 'replay.save', 'media.playPause', 'media.restart', 'audio.pushToTalk', 'audio.pushToMute', 'source.toggle', 'filter.toggle', 'record.chapter', 'screenshot.program', 'screenshot.source', 'virtualcam.start', 'virtualcam.stop', 'transition.quick', 'audio.mute', 'audio.unmute', 'media.stop', 'media.next', 'media.previous', 'source.show', 'source.hide', 'item.toggle', 'engine.hotkey'] as const;
export type HotkeyAction = (typeof HOTKEY_ACTIONS)[number];
export interface HotkeyBinding {
  action: HotkeyAction;
  /** Scene id (scene.select) or audio channel id (audio.toggleMute). */
  arg?: string;
  /** KeyboardEvent.code ("KeyS", "F5", "Digit1", "Numpad1", ...). */
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** Registered system-wide (works while another program has the focus). */
  global: boolean;
}
export interface HotkeyState {
  bindings: HotkeyBinding[];
  /** Per binding: ok, or taken (another program owns the global chord). */
  results: { status: 'ok' | 'taken' }[];
  registered: number;
}

/** Phase 13: resolution check (video.check) and pre-broadcast check (preflight.run). */
export interface VideoCheckResult {
  findings: PresetFinding[];
  orientation: 'landscape' | 'portrait' | 'square';
  ratio: string;
}
export interface PreflightTarget {
  id: string;
  name: string;
  enabled: boolean;
  adapter: string;
  width: number;
  height: number;
  fps: number;
  videoKbps: number;
  audioKbps: number;
  encoder: string;
  ownEncoder: boolean;
  hasKey: boolean;
  findings: PresetFinding[];
}
export interface PreflightResult {
  targets: PreflightTarget[];
  general: PresetFinding[];
  summary: {
    enabled: number;
    errors: number;
    warnings: number;
    estimatedKbps: number;
    videoEncoders: number;
    sharedEncoderGroups: number;
    usesGpuEncoder: boolean;
    usesCpuEncoder: boolean;
    basis: 'settings';
  };
}

/** WP2: playback state of a media source or slideshow (source.media). */
export interface MediaInfo {
  controllable: boolean;
  state: 'none' | 'playing' | 'opening' | 'buffering' | 'paused' | 'stopped' | 'ended' | 'error';
  timeMs: number;
  durationMs: number;
}

/** WP2: one entry of instance.list; name is empty for the default instance. */
export interface InstanceInfo {
  name: string;
  running: boolean;
  current: boolean;
}
