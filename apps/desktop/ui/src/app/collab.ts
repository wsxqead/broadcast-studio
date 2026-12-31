import { isLang, LANG_IDS, translate, type Lang } from '../i18n';
// Co-broadcasting on the program's side (docs/45 §3.2). One controller for the window; the panel only shows it.
//
// Sound and picture paths:
//  - what goes on air: one source per guest in the engine (the guest's source page, or the relay input of an
//    outside program). The engine mixes it and plays it to the host on the monitoring device.
//  - the call: the host publishes what the engine hands over (the chosen picture and sounds, never a guest or the
//    desktop sound), so devices are opened once and nobody hears themselves back.
// The page plays no call sound while hosting; a guest joining from here does.

import type { Room, RemoteTrack, Track } from 'livekit-client';
import type { Bridge } from '../protocol/bridge';
import type { SceneItem, VideoInfo } from '../protocol/types';

export interface Relay {
  srt: string;
  rtmp: string;
  whip: string;
  whipToken: string;
  hostRead: string;
}
export interface Participant {
  id: string;
  name: string;
  kind: 'browser' | 'onframe' | 'external';
  status: 'waiting' | 'approved';
  connected?: boolean;
  tracks?: { source: string; muted: boolean; width: number; height: number }[];
  sourceUrl?: string;
  relay?: Relay;
  external?: { receiving: boolean; bytes: number; protocol: string };
}
export interface RoomView {
  id: string;
  name: string;
  maxParticipants: number;
  inviteUrl: string;
  participants: Participant[];
  relayAvailable?: boolean;
}
/** Which picture and sound of a guest go on air: the call, the relay input, or a source the host made. */
export type Feed = 'call' | 'relay' | `source:${string}`;
export interface Guest {
  participant: Participant;
  seat: number;
  feed: Feed;
  sourceId?: string;
  receiving?: boolean;
  size?: string;
}
export interface CollabSettings {
  videoId: string; // '' none, 'program', or a source/scene id
  audioIds: string[];
  autoAdd: boolean;
  maxParticipants: number;
  name: string;
}
export interface ExternalSettings {
  enabled?: boolean;
  host?: string;
  port?: number;
  cert?: string;
  key?: string;
  lanIp?: string;
  publicIp?: string;
  turn?: boolean;
  turnTlsPort?: number;
}
/** What the running server says about outside access (server external.mjs). */
export interface AccessStatus {
  enabled: boolean;
  active: boolean;
  problems: string[];
  warnings: string[];
  addresses: { name: string; address: string; virtual: boolean; kind: string }[];
  url?: string;
  lanIp?: string;
  publicIp?: string;
  reach?: 'lan' | 'forward' | 'direct' | 'cgnat' | 'not_public';
  certExpires?: string;
  trusted?: boolean | null;
  trustError?: string;
  remoteSeenAt?: number;
  dnsOk?: boolean;
  turn?: { udp: number; tls: number };
  externalLivekit?: boolean;
  ports?: { port: number; to?: number; protocol: string; use: string }[];
}
export interface ServerConfig {
  external?: ExternalSettings;
  mode: 'local' | 'remote';
  serverUrl: string;
  hasKey: boolean;
  livekitUrl: string;
  hasLivekitKey: boolean;
  bundled: boolean;
  running: boolean;
}
export interface CollabState {
  config: ServerConfig | null;
  starting: boolean;
  serverUrl: string;
  hasKey: boolean;
  serverOk: boolean | null;
  access: AccessStatus | null;
  checking: boolean;
  room: RoomView | null;
  guests: Guest[];
  call: 'off' | 'connecting' | 'on' | 'reconnecting';
  quality: Record<string, string>;
  videos: Record<string, Track>;
  remoteAudio: Track[];
  joined: { status: 'waiting' | 'approved'; roomName: string } | null;
  error: string;
  settings: CollabSettings;
}

const SETTINGS_KEY = 'collab.settings';
export // A live input must not spend seconds analysing the stream: what arrives meanwhile is played late from then on.
const LIVE_INPUT = 'fflags=nobuffer analyzeduration=300000';
// The engine's browser source puts a page's sound this much behind its picture (measured, with and without a call).
const BROWSER_SOUND_LAG_MS = 90;
const language = (): Lang => {
  const lang = typeof document === 'undefined' ? 'ko' : document.documentElement.lang;
  return isLang(lang) ? lang : 'ko';
};
const SEAT_NAME = (seat: number, lang = language()) => `${translate(lang, 'collab.seatName')} ${seat}`;
export const TALK_NAME = (seat: number, lang = language()) => `${translate(lang, 'collab.talkName')} ${seat}`;
/** A source made while another language was chosen keeps its name. */
const sameSeat = (name: string, wanted: string, make: (seat: number, lang: Lang) => string) => {
  const seat = Number(wanted.slice(wanted.lastIndexOf(' ') + 1));
  return LANG_IDS.some((l) => make(seat, l) === name);
};
export const isSeatName = (name: string) => LANG_IDS.some((l) => name.startsWith(translate(l, 'collab.seatName')));
export const isCollabName = (name: string) => isSeatName(name) || LANG_IDS.some((l) => name.startsWith(translate(l, 'collab.talkName')));
/** Desktop sound carries the guests (monitoring) back to them: never sent into the call. */
export const isDesktopSound = (sourceType: string, role: string) => sourceType === 'wasapi_output_capture' || role.startsWith('desktop');

const defaults: CollabSettings = { videoId: '', audioIds: ['global:mic'], autoAdd: true, maxParticipants: 4, name: '' };
function storedSettings(): CollabSettings {
  try {
    return { ...defaults, ...JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? '{}') };
  } catch {
    return defaults;
  }
}

class ApiFailure extends Error {}

interface FeedAbout {
  type: string;
  slots: number;
  slotBytes: number;
  audioSamples: number;
  sampleRate: number;
}
interface SharedEvent {
  getBuffer(): ArrayBuffer;
  additionalData: FeedAbout;
}
interface FeedEvents {
  addEventListener(type: string, listener: (e: never) => void): void;
  removeEventListener(type: string, listener: (e: never) => void): void;
  releaseBuffer?: (buffer: ArrayBuffer) => void;
}
interface Generator extends MediaStreamTrack {
  writable: WritableStream<VideoFrame | AudioData>;
}

/** The engine's picture and sound as two media tracks (frames arrive in a buffer the host writes). */
async function engineTracks(bridge: Bridge, request: Record<string, unknown>): Promise<{ video?: Generator; audio?: Generator; stop: () => void }> {
  const webview = (window.chrome as unknown as { webview: FeedEvents }).webview;
  const Make = (window as unknown as { MediaStreamTrackGenerator: new (o: { kind: string }) => Generator }).MediaStreamTrackGenerator;
  let buffer: ArrayBuffer | null = null;
  let about: FeedAbout | null = null;
  let read = 0;
  let audioTime = 0;
  let video: Generator | undefined;
  let audio: Generator | undefined;
  let videoWriter: WritableStreamDefaultWriter<VideoFrame | AudioData> | undefined;
  let audioWriter: WritableStreamDefaultWriter<VideoFrame | AudioData> | undefined;
  let firstPicture: () => void = () => undefined;
  let size = { width: 0, height: 0 };
  const pictured = new Promise<void>((resolve) => (firstPicture = resolve));

  const onBuffer = (e: SharedEvent) => {
    if (e.additionalData?.type !== 'collab.feed') return;
    buffer = e.getBuffer();
    about = e.additionalData;
  };
  const onMessage = (e: { data: unknown }) => {
    const m = e.data as { type?: string; slot?: number; width?: number; height?: number; written?: number };
    if (m?.type !== 'collab.feed' || !buffer || !about) return;
    if (videoWriter && m.slot !== undefined && m.width && m.height) {
      const data = new Uint8Array(buffer, m.slot * about.slotBytes, m.width * m.height * 4);
      const frame = new VideoFrame(data, { format: 'BGRA', codedWidth: m.width, codedHeight: m.height, timestamp: Math.round(performance.now() * 1000) });
      void videoWriter.write(frame).catch(() => frame.close());
      size = { width: m.width, height: m.height };
      firstPicture();
    }
    if (audioWriter && m.written !== undefined && m.written > read) {
      if (m.written - read > about.sampleRate / 5) read = m.written - about.sampleRate / 50; // fell behind: skip
      const ring = new Float32Array(buffer, about.slots * about.slotBytes, about.audioSamples);
      const samples = new Float32Array(m.written - read);
      for (let i = 0; i < samples.length; i += 1) samples[i] = ring[(read + i) % about.audioSamples];
      read = m.written;
      const chunk = new AudioData({ format: 'f32', sampleRate: about.sampleRate, numberOfChannels: 1, numberOfFrames: samples.length, timestamp: audioTime, data: samples });
      audioTime += Math.round((samples.length * 1e6) / about.sampleRate);
      void audioWriter.write(chunk).catch(() => chunk.close());
    }
  };
  webview.addEventListener('sharedbufferreceived', onBuffer as (e: never) => void);
  webview.addEventListener('message', onMessage as (e: never) => void);
  const stop = () => {
    webview.removeEventListener('sharedbufferreceived', onBuffer as (e: never) => void);
    webview.removeEventListener('message', onMessage as (e: never) => void);
    video?.stop();
    audio?.stop();
    if (buffer) webview.releaseBuffer?.(buffer);
    buffer = null;
    void bridge.request('collab.feed', { videoId: '', audio: [] }).catch(() => undefined);
  };
  try {
    const got = await bridge.request<{ video: boolean; audio: number }>('collab.feed', request);
    if (got.video) {
      video = new Make({ kind: 'video' });
      videoWriter = video.writable.getWriter();
      await Promise.race([pictured, new Promise((resolve) => window.setTimeout(resolve, 3000))]);
      // A generated track reports no size, and the call library needs one to plan its layers.
      const settings = video.getSettings.bind(video);
      video.getSettings = () => ({ ...settings(), ...(size.width ? size : { width: 1280, height: 720 }), frameRate: 30 });
    }
    if (got.audio) {
      audio = new Make({ kind: 'audio' });
      audioWriter = audio.writable.getWriter();
    }
  } catch (e) {
    stop();
    throw e;
  }
  return { video, audio, stop };
}

export class CollabController {
  state: CollabState = {
    config: null,
    starting: false,
    serverUrl: '',
    hasKey: false,
    serverOk: null,
    access: null,
    checking: false,
    room: null,
    guests: [],
    call: 'off',
    quality: {},
    videos: {},
    remoteAudio: [],
    joined: null,
    error: '',
    settings: storedSettings(),
  };
  private readonly listeners = new Set<() => void>();
  private room: Room | null = null;
  private feed: { stop: () => void } | null = null;
  private timer = 0;
  private busy = false;
  private seats = new Map<string, { seat: number; feed: Feed; sourceId?: string; created: boolean }>();
  private seat: { url: string; roomId: string; participantId: string; ticket: string } | null = null;

  constructor(private readonly bridge: Bridge) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = (): CollabState => this.state;
  private set(change: Partial<CollabState>): void {
    this.state = { ...this.state, ...change };
    for (const l of this.listeners) l();
  }
  private fail(e: unknown): void {
    this.set({ error: e instanceof Error ? e.message : String(e) });
  }
  configure(change: Partial<CollabSettings>): void {
    const settings = { ...this.state.settings, ...change };
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    this.set({ settings });
    if (this.room && (change.videoId !== undefined || change.audioIds !== undefined)) void this.republish();
  }

  // ------------------------------------------------------------ server

  private async api<T>(method: string, path: string, body?: Record<string, unknown>): Promise<T> {
    const r = await this.bridge.request<{ status: number; body: string }>('collab.api', { method, path, ...(body ? { body } : {}) }, 12000);
    if (r.status === 0) {
      this.set({ serverOk: false });
      throw new ApiFailure('server_unreachable');
    }
    const value = JSON.parse(r.body || '{}') as T & { error?: string };
    this.set({ serverOk: true });
    if (r.status >= 400) throw new ApiFailure(value.error ?? `http_${r.status}`);
    return value;
  }

  private applyConfig(config: ServerConfig): void {
    this.set({ config, serverUrl: config.serverUrl, hasKey: config.hasKey });
  }

  async load(): Promise<void> {
    try {
      const config = await this.bridge.request<ServerConfig>('collab.get');
      this.applyConfig(config);
      // A local server that is not running has no rooms: opening the panel starts nothing.
      if (!config.hasKey || this.state.room || (config.mode === 'local' && !config.running)) return;
      const list = await this.api<{ rooms: RoomView[] }>('GET', '/rooms');
      if (list.rooms.length) this.adopt(list.rooms[0]);
    } catch (e) {
      this.fail(e);
    }
  }

  async saveServer(change: Record<string, unknown>): Promise<boolean> {
    try {
      this.applyConfig(await this.bridge.request<ServerConfig>('collab.set', change));
      this.set({ error: '' });
      await this.load();
      return true;
    } catch (e) {
      this.fail(e);
      return false;
    }
  }

  /** Local mode: the server runs only while a room is wanted. Waits until it answers. */
  private async startServer(): Promise<void> {
    this.applyConfig(await this.bridge.request<ServerConfig>('collab.server', { action: 'start' }, 15000));
    if (this.state.config?.mode !== 'local') return;
    for (let tries = 0; tries < 60; tries += 1) {
      // eslint-disable-next-line no-await-in-loop -- waiting for the server to come up
      await new Promise((resolve) => window.setTimeout(resolve, 500));
      // eslint-disable-next-line no-await-in-loop
      const status = await this.bridge.request<ServerConfig>('collab.server', { action: 'status' });
      this.applyConfig(status);
      if (!status.running) throw new ApiFailure('server_exited');
      try {
        // eslint-disable-next-line no-await-in-loop
        await this.api('GET', '/rooms');
        return;
      } catch (e) {
        if (!(e instanceof ApiFailure) || (e.message !== 'server_unreachable' && e.message !== 'starting')) throw e;
      }
    }
    throw new ApiFailure('server_unreachable');
  }

  private async stopServer(): Promise<void> {
    if (this.state.config?.mode !== 'local') return;
    await this.bridge
      .request<ServerConfig>('collab.server', { action: 'stop' }, 10000)
      .then((c) => this.applyConfig(c))
      .catch(() => undefined);
  }

  private polls = 0;

  private async readAccess(): Promise<void> {
    const r = await this.api<{ external: AccessStatus }>('GET', '/status');
    this.set({ access: r.external });
  }

  /** Asks the server what outsiders can reach; with no room open it is started for this and stopped again. */
  async checkAccess(): Promise<void> {
    if (this.state.checking || this.state.starting) return;
    this.set({ checking: true, error: '' });
    try {
      if (!this.state.room) await this.startServer();
      await this.readAccess();
    } catch (e) {
      this.fail(e);
    } finally {
      if (!this.state.room) await this.stopServer();
      this.set({ checking: false });
    }
  }

  // ------------------------------------------------------------ room (host)

  private adopt(room: RoomView): void {
    this.set({ room, error: '' });
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => void this.poll(), 1500);
    void this.poll();
    void this.startCall();
  }

  async createRoom(roomName: string): Promise<void> {
    if (this.state.starting || this.state.room) return;
    this.set({ starting: true, error: '' });
    try {
      await this.startServer();
      const { name, maxParticipants } = this.state.settings;
      const made = await this.api<RoomView>('POST', '/rooms', { name: roomName, hostName: name || 'host', maxParticipants });
      this.adopt({ ...made, participants: made.participants ?? [] });
    } catch (e) {
      this.fail(e);
      await this.stopServer();
    } finally {
      this.set({ starting: false });
    }
  }

  /** Ends the co-broadcast room only. Streaming and recording are not touched. */
  async closeRoom(): Promise<void> {
    const room = this.state.room;
    if (!room) return;
    try {
      await this.api('DELETE', `/rooms/${room.id}`);
    } catch (e) {
      this.fail(e);
      if (!(e instanceof ApiFailure) || e.message !== 'no_room') return;
    }
    await this.leaveRoom();
  }

  private async leaveRoom(): Promise<void> {
    window.clearInterval(this.timer);
    await this.stopCall();
    const gone = [...this.seats.keys()];
    await Promise.all(gone.map((id) => this.release(id)));
    this.set({ room: null, guests: [], access: null });
    await this.bridge.request('collab.sourceState', { sources: [] }).catch(() => undefined);
    await this.stopServer();
  }

  private act(path: string): Promise<void> {
    const room = this.state.room;
    if (!room) return Promise.resolve();
    return this.api('POST', `/rooms/${room.id}${path}`)
      .then(() => this.poll())
      .catch((e) => this.fail(e));
  }
  approve = (pid: string) => this.act(`/participants/${pid}/approve`);
  reject = (pid: string) => this.act(`/participants/${pid}/reject`);
  kick = (pid: string) => this.act(`/participants/${pid}/kick`);
  renewInvite = () => this.act('/invite');

  private async poll(): Promise<void> {
    const open = this.state.room;
    if (!open || this.busy) return;
    this.busy = true;
    try {
      const room = await this.api<RoomView>('GET', `/rooms/${open.id}`);
      if (this.state.room?.id !== open.id) return;
      this.set({ room, error: this.state.error === 'server_unreachable' ? '' : this.state.error });
      await this.syncGuests(room);
      if (this.state.config?.mode === 'local' && this.state.config.external?.enabled && this.polls++ % 4 === 0) await this.readAccess();
    } catch (e) {
      if (e instanceof ApiFailure && e.message === 'no_room') await this.leaveRoom();
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }

  // ------------------------------------------------------------ guest sources in the engine

  private async syncGuests(room: RoomView): Promise<void> {
    const approved = room.participants.filter((p) => p.status === 'approved');
    for (const id of [...this.seats.keys()]) {
      // eslint-disable-next-line no-await-in-loop -- at most 16 seats, one after another on purpose
      if (!approved.some((p) => p.id === id)) await this.release(id);
    }
    for (const p of approved) {
      let entry = this.seats.get(p.id);
      if (!entry) {
        let seat = 1;
        while ([...this.seats.values()].some((s) => s.seat === seat)) seat += 1;
        entry = { seat, feed: p.kind === 'external' ? 'relay' : 'call', created: false };
        this.seats.set(p.id, entry);
      }
      const ready = entry.feed === 'call' ? !!p.sourceUrl : entry.feed === 'relay' ? !!p.relay : true;
      if (!entry.created && ready && this.state.settings.autoAdd) {
        entry.created = true;
        // eslint-disable-next-line no-await-in-loop -- sources are created one after another
        await this.addSources(p, entry).catch((e) => {
          entry.created = false;
          this.fail(e);
        });
      }
    }
    const watched = [...this.seats.values()].filter((s) => s.sourceId).map((s) => ({ id: s.sourceId!, restart: s.feed !== 'call' }));
    const states = watched.length
      ? (await this.bridge.request<{ sources: { id: string; receiving: boolean; width: number; height: number }[] }>('collab.sourceState', { sources: watched })).sources
      : [];
    this.set({
      guests: approved.map((participant) => {
        const s = this.seats.get(participant.id)!;
        const state = states.find((x) => x.id === s.sourceId);
        // A browser source has no frames to look at: for the call's picture the server says what it receives.
        const camera = participant.connected ? participant.tracks?.find((t) => t.source === 'CAMERA' && !t.muted) : undefined;
        const receiving = s.feed === 'call' ? !!camera : state?.receiving;
        const at = s.feed === 'call' ? camera : state;
        return { participant, seat: s.seat, feed: s.feed, sourceId: s.sourceId, receiving: s.sourceId ? receiving : undefined, size: at?.width ? `${at.width}×${at.height}` : undefined };
      }),
    });
  }

  private async sources(): Promise<{ id: string; name: string; type: string }[]> {
    return (await this.bridge.request<{ sources: { id: string; name: string; type: string }[] }>('source.listAll')).sources;
  }

  /** The seat's source keeps its place, size and filters from one guest to the next: only its address changes. */
  private async seatSource(name: string, type: string, settings: Record<string, unknown>): Promise<{ id: string; made: boolean }> {
    const make = isSeatName(name) ? SEAT_NAME : TALK_NAME;
    const found = (await this.sources()).find((s) => sameSeat(s.name, name, make));
    if (found && found.type.startsWith(type)) {
      await this.bridge.request('source.setProperties', { sourceId: found.id, settings }, 15000);
      return { id: found.id, made: false };
    }
    const { sceneId } = await this.bridge.request<{ sceneId: string }>('source.list'); // the scene being edited
    const made = await this.bridge.request<{ sourceId: string }>('source.create', { sceneId, type, name: found ? `${name} (${type === 'browser_source' ? '통화' : '중계'})` : name, settings }, 20000);
    return { id: made.sourceId, made: true };
  }

  private async addSources(p: Participant, entry: { seat: number; feed: Feed; sourceId?: string }): Promise<void> {
    const page = (url: string, width: number, height: number) => ({ url, width, height, reroute_audio: true, shutdown: false, restart_when_active: false });
    if (entry.feed === 'call') {
      const seat = await this.seatSource(SEAT_NAME(entry.seat), 'browser_source', page(p.sourceUrl!, 1280, 720));
      entry.sourceId = seat.id;
      // A new source only: a value the host has set on it since is kept.
      await this.bridge.request('audio.setAdvanced', { id: seat.id, monitoring: true, ...(seat.made ? { syncOffsetMs: -BROWSER_SOUND_LAG_MS } : {}) });
      return;
    }
    if (entry.feed === 'relay') {
      entry.sourceId = (await this.seatSource(SEAT_NAME(entry.seat), 'ffmpeg_source', {
        is_local_file: false,
        input: p.relay!.hostRead,
        input_format: 'mpegts',
        ffmpeg_options: LIVE_INPUT,
        reconnect_delay_sec: 2,
        buffering_mb: 1,
        clear_on_media_end: true,
        restart_on_activate: false,
        close_when_inactive: false,
      })).id;
    } else {
      entry.sourceId = entry.feed.slice('source:'.length);
    }
    // The talk voice of a guest whose picture comes from elsewhere: played to the host only, never on air.
    if (p.sourceUrl) {
      const talk = await this.seatSource(TALK_NAME(entry.seat), 'browser_source', page(p.sourceUrl, 16, 16));
      await this.bridge.request('audio.setAdvanced', { id: talk.id, monitoring: true, tracks: [] });
    }
  }

  private async release(pid: string): Promise<void> {
    const entry = this.seats.get(pid);
    this.seats.delete(pid);
    if (!entry) return;
    const all = await this.sources().catch(() => []);
    const blank = [SEAT_NAME, TALK_NAME].flatMap((make) => all.filter((s) => sameSeat(s.name, make(entry.seat), make)));
    // The seat stays in the scene, empty: no page to keep running and no input to keep waiting for.
    await Promise.all(
      blank.map((s) =>
        this.bridge
          .request('source.setProperties', { sourceId: s.id, settings: s.type.startsWith('browser_source') ? { url: 'about:blank' } : { input: '' } }, 15000)
          .catch(() => undefined),
      ),
    );
  }

  async chooseFeed(pid: string, feed: Feed): Promise<void> {
    const entry = this.seats.get(pid);
    if (!entry || entry.feed === feed) return;
    await this.release(pid);
    this.seats.set(pid, { seat: entry.seat, feed, created: false });
    await this.poll();
  }

  /** A direct SRT input the outside program calls into (needs the port to be reachable). */
  async addDirectSrt(name: string, port: number, passphrase: string, latencyMs: number): Promise<void> {
    try {
      const secret = passphrase ? `&passphrase=${encodeURIComponent(passphrase)}&pbkeylen=16` : '';
      const { sceneId } = await this.bridge.request<{ sceneId: string }>('source.list');
      await this.bridge.request(
        'source.create',
        {
          sceneId,
          type: 'ffmpeg_source',
          name,
          settings: { is_local_file: false, input: `srt://0.0.0.0:${port}?mode=listener&latency=${latencyMs * 1000}${secret}`, input_format: 'mpegts', ffmpeg_options: LIVE_INPUT, reconnect_delay_sec: 2, buffering_mb: 1, clear_on_media_end: true, restart_on_activate: false, close_when_inactive: false },
        },
        20000,
      );
      this.set({ error: '' });
    } catch (e) {
      this.fail(e);
    }
  }

  /** Places the guest sources of the current scene (and the host's own picture, if it is in the scene). */
  async arrange(kind: 'grid' | 'big' | 'side', video: VideoInfo): Promise<void> {
    try {
      const list = await this.bridge.request<{ sceneId: string; items: SceneItem[] }>('source.list');
      const own = list.items.filter((i) => i.sourceId === this.state.settings.videoId);
      const guests = list.items.filter((i) => isSeatName(i.name) || this.state.guests.some((g) => g.sourceId === i.sourceId && !own.includes(i))).sort((a, b) => a.name.localeCompare(b.name));
      const items = [...own, ...guests].filter((i) => i.visible);
      if (!items.length) return;
      const boxes = layoutBoxes(kind, items.length, video.baseWidth, video.baseHeight);
      await Promise.all(
        items.map((item, i) =>
          this.bridge.request('source.setTransform', {
            sceneId: list.sceneId,
            itemId: item.itemId,
            x: boxes[i].x,
            y: boxes[i].y,
            boundsType: 2, // fit inside the box, keeping the shape
            boundsWidth: boxes[i].w,
            boundsHeight: boxes[i].h,
            boundsAlignment: 0,
          }),
        ),
      );
    } catch (e) {
      this.fail(e);
    }
  }

  // ------------------------------------------------------------ call

  private async publish(room: Room): Promise<void> {
    const { Track: T, VideoPresets } = await import('livekit-client');
    const { videoId, audioIds, maxParticipants } = this.state.settings;
    const small = (this.state.room?.maxParticipants ?? maxParticipants) > 4;
    const tracks = await engineTracks(this.bridge, { videoId, audio: audioIds.map((id) => ({ id })), width: small ? 960 : 1280, height: small ? 540 : 720, fps: 30 });
    this.feed = tracks;
    if (tracks.audio) await room.localParticipant.publishTrack(tracks.audio, { source: T.Source.Microphone, red: true, dtx: false });
    if (tracks.video) {
      const preset = small ? VideoPresets.h540 : VideoPresets.h720;
      await room.localParticipant.publishTrack(tracks.video, { source: T.Source.Camera, videoEncoding: preset.encoding, videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360], simulcast: true });
    }
  }

  private async republish(): Promise<void> {
    const room = this.room;
    if (!room) return;
    try {
      for (const publication of [...room.localParticipant.trackPublications.values()]) {
        // eslint-disable-next-line no-await-in-loop -- two tracks at most
        if (publication.track) await room.localParticipant.unpublishTrack(publication.track);
      }
      this.feed?.stop();
      this.feed = null;
      await this.publish(room);
    } catch (e) {
      this.fail(e);
    }
  }

  private async connect(url: string, token: string, hear: boolean): Promise<void> {
    const lk = await import('livekit-client');
    const room = new lk.Room({ dynacast: true, adaptiveStream: false });
    this.room = room;
    this.set({ call: 'connecting' });
    const refresh = () => {
      const videos: Record<string, Track> = {};
      const audio: Track[] = [];
      const quality: Record<string, string> = { self: room.localParticipant.connectionQuality };
      for (const p of room.remoteParticipants.values()) {
        quality[p.identity] = p.connectionQuality;
        for (const publication of p.trackPublications.values()) {
          const track = publication.track as RemoteTrack | undefined;
          if (!track || publication.isMuted) continue;
          if (publication.source === lk.Track.Source.Camera) videos[p.identity] = track;
          else if (hear) audio.push(track);
        }
      }
      this.set({ videos, remoteAudio: audio, quality });
    };
    // Small pictures only; sound only where this page is the listener (a guest), not where the engine plays it.
    const take = (publication: { source: string; setSubscribed: (on: boolean) => void; setVideoQuality: (q: number) => void }) => {
      if (publication.source === lk.Track.Source.Camera) {
        publication.setSubscribed(true);
        publication.setVideoQuality(lk.VideoQuality.LOW);
      } else if (hear) publication.setSubscribed(true);
    };
    room
      .on(lk.RoomEvent.TrackPublished, (publication) => take(publication as never))
      .on(lk.RoomEvent.TrackSubscribed, refresh)
      .on(lk.RoomEvent.TrackUnsubscribed, refresh)
      .on(lk.RoomEvent.TrackMuted, refresh)
      .on(lk.RoomEvent.TrackUnmuted, refresh)
      .on(lk.RoomEvent.ParticipantDisconnected, refresh)
      .on(lk.RoomEvent.ConnectionQualityChanged, refresh)
      .on(lk.RoomEvent.Reconnecting, () => this.set({ call: 'reconnecting' }))
      .on(lk.RoomEvent.Reconnected, () => this.set({ call: 'on' }))
      .on(lk.RoomEvent.Disconnected, () => {
        if (this.room !== room) return;
        this.room = null;
        this.feed?.stop();
        this.feed = null;
        this.set({ call: 'off', videos: {}, remoteAudio: [] });
        if (this.state.room) window.setTimeout(() => void this.startCall(), 3000);
      });
    await room.connect(url, token, { autoSubscribe: false });
    for (const p of room.remoteParticipants.values()) for (const publication of p.trackPublications.values()) take(publication as never);
    await this.publish(room);
    this.set({ call: 'on' });
    refresh();
  }

  async startCall(): Promise<void> {
    const open = this.state.room;
    if (!open || this.room || this.state.call === 'connecting') return;
    try {
      const t = await this.api<{ url: string; token: string }>('POST', `/rooms/${open.id}/token`);
      await this.connect(t.url, t.token, false);
    } catch (e) {
      this.fail(e);
      await this.stopCall();
    }
  }

  async stopCall(): Promise<void> {
    const room = this.room;
    this.room = null;
    this.feed?.stop();
    this.feed = null;
    this.set({ call: 'off', videos: {}, remoteAudio: [], quality: {} });
    await room?.disconnect();
  }

  // ------------------------------------------------------------ joining someone else's room from this program

  private async guestApi<T>(url: string, method: string, path: string, ticket: string, body?: Record<string, unknown>): Promise<T> {
    const r = await this.bridge.request<{ status: number; body: string }>('collab.guest', { url, method, path, ticket, ...(body ? { body } : {}) }, 12000);
    if (r.status === 0) throw new ApiFailure('server_unreachable');
    const value = JSON.parse(r.body || '{}') as T & { error?: string };
    if (r.status >= 400) throw new ApiFailure(value.error ?? `http_${r.status}`);
    return value;
  }

  async join(invite: string, name: string): Promise<void> {
    try {
      const at = new URL(invite.trim());
      const code = at.hash.slice(1);
      if (at.pathname !== '/join' || !code) throw new ApiFailure('bad_invite');
      const made = await this.guestApi<{ roomId: string; participantId: string; ticket: string; roomName: string }>(at.origin, 'POST', '/join', '', { code, name, kind: 'onframe' });
      this.seat = { url: at.origin, ...made };
      this.set({ joined: { status: 'waiting', roomName: made.roomName }, error: '' });
      window.clearInterval(this.timer);
      this.timer = window.setInterval(() => void this.watchSeat(), 1500);
    } catch (e) {
      this.fail(e instanceof TypeError ? new ApiFailure('bad_invite') : e);
    }
  }

  private async watchSeat(): Promise<void> {
    const seat = this.seat;
    if (!seat || this.busy) return;
    this.busy = true;
    try {
      const mine = await this.guestApi<{ status: string; url?: string; token?: string }>(seat.url, 'GET', `/me/${seat.roomId}/${seat.participantId}`, seat.ticket);
      if (this.seat !== seat) return;
      if (mine.status === 'approved' && !this.room && this.state.call !== 'connecting') {
        this.set({ joined: { status: 'approved', roomName: this.state.joined?.roomName ?? '' } });
        await this.connect(mine.url!, mine.token!, true);
      } else if (mine.status !== 'approved' && mine.status !== 'waiting') {
        await this.leave(false);
        this.set({ error: mine.status });
      }
    } catch (e) {
      if (e instanceof ApiFailure && e.message !== 'server_unreachable') await this.leave(false);
      this.fail(e);
    } finally {
      this.busy = false;
    }
  }

  async leave(tell = true): Promise<void> {
    const seat = this.seat;
    this.seat = null;
    window.clearInterval(this.timer);
    await this.stopCall();
    this.set({ joined: null });
    if (seat && tell) await this.guestApi(seat.url, 'DELETE', `/me/${seat.roomId}/${seat.participantId}`, seat.ticket).catch(() => undefined);
  }
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** grid: equal tiles. big: the first one large with the others in a strip. side: two or more side by side. */
export function layoutBoxes(kind: 'grid' | 'big' | 'side', n: number, width: number, height: number): Box[] {
  const tall = height > width;
  const grid = (count: number, area: Box, cols: number): Box[] => {
    const rows = Math.ceil(count / cols);
    const w = area.w / cols;
    const h = area.h / rows;
    return Array.from({ length: count }, (_, i) => {
      const inRow = Math.floor(i / cols) === rows - 1 ? count - cols * (rows - 1) : cols;
      return { x: area.x + (area.w - inRow * w) / 2 + (i % cols) * w, y: area.y + Math.floor(i / cols) * h, w, h };
    });
  };
  const whole = { x: 0, y: 0, w: width, h: height };
  if (n <= 1) return [whole];
  if (kind === 'side') return grid(n, whole, tall ? 1 : n);
  if (kind === 'big') {
    const strip = tall ? { x: 0, y: height * 0.72, w: width, h: height * 0.28 } : { x: width * 0.75, y: 0, w: width * 0.25, h: height };
    const main = tall ? { x: 0, y: 0, w: width, h: height * 0.72 } : { x: 0, y: 0, w: width * 0.75, h: height };
    return [main, ...grid(n - 1, strip, tall ? n - 1 : 1)];
  }
  const long = Math.ceil(Math.sqrt(n));
  return grid(n, whole, tall ? Math.ceil(n / long) : long);
}

let instance: CollabController | null = null;
/** Made when the panel is first opened: nothing runs for people who never co-broadcast. */
export function collabController(bridge: Bridge): CollabController {
  instance ??= new CollabController(bridge);
  return instance;
}
