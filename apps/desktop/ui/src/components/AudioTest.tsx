import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { useOcclusion } from '../app/occlusion';
import { BridgeError } from '../protocol/bridge';
import type {
  AppSettings,
  AudioData,
  AudioDevices,
  Command,
  ConfigSnapshot,
  EngineState,
  FilterList,
  FolderCheck,
  OutputsData,
  ProfileDoc,
  RecordingPresetDoc,
  SourceProperties,
  SourceType,
} from '../protocol/types';

/**
 * Diagnostics only (dev server, ?audioTest=1 or 2): Phase 5.4 audio + recording
 * scenario through the real host. Every step goes to the host log
 * ("UI: AUDIOTEST ...", diag.log); with &autoQuit=1 the run ends with app.quit.
 *
 * Privacy: no real microphone or system audio is captured. Device LISTS are
 * read (names are not logged, only counts). Device sources are created only
 * with device ids Windows does not have ("test-missing-device-*": the plugin
 * finds nothing to open) or, for program audio, without a program. Monitoring
 * is switched on only while the source volume is -inf (libobs monitoring
 * ignores mute but applies the volume), so nothing is heard. The test tone
 * (asset tone-1khz.wav, -12 dBFS) is the only sound.
 *
 * 1: devices, levels, volume/mute, balance/mono/sync/tracks, monitoring,
 *    filters (gain, limiter, compressor, noise gate, noise suppression,
 *    expander), global channels, audio sources, recording folder, formats,
 *    encoders, file names, encoder sharing, independent outputs, failures.
 *    Files are listed as "AUDIOTEST FILE ..." for the decode check (ffprobe).
 * 2: after a restart: advanced properties, filters, global channel, recording
 *    settings restored.
 * Not translated (test tool).
 */
type Step = { name: string; ok: boolean; detail: string };
let started = false; // React StrictMode runs effects twice in dev

const MISSING_DESKTOP = 'test-missing-device-desktop';
const MISSING_MIC = 'test-missing-device-mic';

export function AudioTest({ mode }: { mode: number }) {
  const { bridge } = useApp();
  const [steps, setSteps] = useState<Step[]>([]);
  const [done, setDone] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOcclusion(ref, true);

  useEffect(() => {
    if (started) return;
    started = true;
    const log: Step[] = [];
    const say = (text: string) => bridge.request('diag.log', { text: text.slice(0, 1900) }).catch(() => undefined);
    const add = (name: string, ok: boolean, detail = '') => {
      log.push({ name, ok, detail });
      setSteps([...log]);
      void say(`AUDIOTEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
    };
    const req = <T,>(cmd: Command, params: Record<string, unknown> = {}) => bridge.request<T>(cmd, params, 30000);
    const refused = async (name: string, cmd: Command, params: Record<string, unknown>, reason: string) => {
      try {
        await req(cmd, params);
        add(name, false, 'accepted');
      } catch (e) {
        const m = e instanceof BridgeError ? e.message : String(e);
        add(name, m.startsWith(`${reason}|`), m);
      }
    };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const waitFor = async (pred: () => Promise<boolean>, tries = 40, ms = 250) => {
      for (let i = 0; i < tries; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- polling the engine on purpose
        if (await pred()) return true;
        // eslint-disable-next-line no-await-in-loop
        await sleep(ms);
      }
      return false;
    };
    const state = () => req<EngineState>('engine.getState');
    const audio = async () => (await req<AudioData>('audio.list')).channels;
    const channel = async (id: string) => (await audio()).find((c) => c.id === id);
    const config = () => req<ConfigSnapshot>('config.list');
    const outputs = () => req<OutputsData>('output.list');

    // Levels from audio.level (~20 Hz): average of the samples in a window.
    const samples: Record<string, { t: number; l: number; r: number; pl: number; pr: number }[]> = {};
    const offLevel = bridge.on('audio.level', (d) => {
      const now = performance.now();
      for (const l of d.levels) {
        const arr = (samples[l.id] ??= []);
        arr.push({ t: now, l: l.magnitudeL, r: l.magnitudeR, pl: l.peakL, pr: l.peakR });
        if (arr.length > 200) arr.shift();
      }
    });
    const level = async (id: string, settleMs = 600, windowMs = 700) => {
      await sleep(settleMs + windowMs);
      const now = performance.now();
      const win = (samples[id] ?? []).filter((s) => s.t >= now - windowMs);
      const avg = (k: 'l' | 'r' | 'pl' | 'pr') => (win.length ? win.reduce((a, s) => a + s[k], 0) / win.length : -96);
      return { l: avg('l'), r: avg('r'), pl: avg('pl'), pr: avg('pr'), n: win.length };
    };
    const fmt = (x: { l: number; r: number; pl?: number }) => `L ${x.l.toFixed(1)} R ${x.r.toFixed(1)}${x.pl !== undefined ? ` peakL ${x.pl.toFixed(1)}` : ''} dB`;
    const filters = (sourceId: string) => req<FilterList>('filter.list', { sourceId });
    const setFilter = (sourceId: string, filter: string, settings: Record<string, unknown>) =>
      req<SourceProperties>('source.setProperties', { sourceId, filter, settings });
    const activeProfile = async () => {
      const c = await config();
      return c.items.profile.find((p) => p.id === c.activeProfileId) as ProfileDoc;
    };
    const recordingPreset = async () => {
      const c = await config();
      const p = c.items.profile.find((x) => x.id === c.activeProfileId) as ProfileDoc;
      return c.items.recordingPreset.find((r) => r.id === p.recordingPresetId) as RecordingPresetDoc;
    };
    // Right after "Idle" the recording's worker may still release the session
    // (the host then refuses with recording_on, by rule): try again shortly.
    const updateRec = async (data: Record<string, unknown>) => {
      const id = (await recordingPreset()).id;
      for (let i = 0; ; i += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop -- retry on purpose
          return await req('config.update', { kind: 'recordingPreset', id, data });
        } catch (e) {
          if (!(e instanceof BridgeError && e.message.startsWith('recording_on|')) || i >= 20) throw e;
          // eslint-disable-next-line no-await-in-loop
          await sleep(250);
        }
      }
    };
    const recState = async () => (await outputs()).recording?.state;
    // recording.start, retried while the previous session is still released (rec_busy).
    const startRec = async () => {
      for (let i = 0; ; i += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop -- retry on purpose
          return await req<{ path: string }>('recording.start');
        } catch (e) {
          if (!(e instanceof BridgeError && e.message.startsWith('rec_busy|')) || i >= 20) throw e;
          // eslint-disable-next-line no-await-in-loop
          await sleep(250);
        }
      }
    };
    // Records about `ms` and returns the file path (state events from the host).
    const record = async (ms: number, during?: () => Promise<void>) => {
      const r = await startRec();
      const on = await waitFor(async () => (await recState()) === 'Streaming', 60, 200);
      const t0 = performance.now();
      if (during) await during();
      const left = ms - (performance.now() - t0);
      if (left > 0) await sleep(left);
      await req('recording.stop');
      const off = await waitFor(async () => (await recState()) === 'Idle', 120, 250);
      return { path: r.path, ok: on && off };
    };

    const run = async () => {
      // The tone source of the development template ("테스트 톤", id "tone").
      const s0 = await state();
      const tone = s0.audio?.channels.find((c) => c.sourceType === 'ffmpeg_source');
      if (!tone) {
        add('test tone channel present', false, 'no media channel in the mixer');
        return;
      }
      const toneId = tone.id;
      const recDir = (await req<FolderCheck>('recording.check')).defaultFolder ?? '';

      if (mode === 2) {
        // ---- after a restart: what mode 1 left behind is restored
        const ch = await channel(toneId);
        add(
          'restart: tone advanced properties restored',
          !!ch && ch.mono && Math.abs(ch.balance - 0.3) < 0.01 && ch.syncOffsetMs === 120 && ch.tracks.map((x) => x.track).join(',') === '1,3',
          `mono ${ch?.mono} balance ${ch?.balance} sync ${ch?.syncOffsetMs} tracks ${ch?.tracks.map((x) => x.track).join(',')}`,
        );
        const fl = await filters(toneId);
        const comp = fl.filters.find((f) => f.type === 'compressor_filter');
        const gain = fl.filters.find((f) => f.type === 'gain_filter');
        add('restart: tone filters restored (order, enabled)', fl.filters.map((f) => f.type).join(',') === 'compressor_filter,gain_filter' && !!comp?.enabled && gain?.enabled === false, fl.filters.map((f) => `${f.name}:${f.enabled}`).join(' '));
        const gp = gain ? await req<SourceProperties>('source.getProperties', { sourceId: toneId, filter: gain.name }) : null;
        const db = gp?.properties.find((p) => p.name === 'db') as { value: number } | undefined;
        add('restart: filter settings restored (gain -6 dB)', db?.value === -6, `db ${db?.value}`);
        const g = await channel('global:desktop');
        add('restart: global desktop channel restored (missing device)', g?.device?.status === 'not_found' && Math.abs((g?.volumeDb ?? 0) + 6) < 0.1 && g.filters === 1, `status ${g?.device?.status} vol ${g?.volumeDb?.toFixed(1)} filters ${g?.filters}`);
        const mic = await channel('global:mic');
        add('restart: disabled microphone stays off (no source)', !mic && (await req<AudioData>('audio.list')).global.mic === 'disabled');
        const rp = await recordingPreset();
        add(
          'restart: recording preset restored',
          rp.container === 'mkv' && rp.video.rateControl === 'cqp' && rp.video.cqLevel === 20 && (rp.audio.tracks ?? []).map((x) => x.track).join(',') === '1,2',
          `${rp.container} ${rp.video.rateControl} cq ${rp.video.cqLevel} tracks ${(rp.audio.tracks ?? []).map((x) => x.track).join(',')}`,
        );
        const st = await req<AppSettings>('settings.get');
        add('restart: recording folder restored', (st.recordingFolder ?? '').endsWith('/custom-rec'), st.recordingFolder ?? '');
        const out = await outputs();
        add('restart: recording format shown', out.recording?.format === 'mkv' && out.recording?.audioTracks === 2, `${out.recording?.format} tracks ${out.recording?.audioTracks}`);
        // Leave the global device off again.
        const ap = (await activeProfile()).audioPresetId;
        await req('config.update', { kind: 'audioPreset', id: ap, data: { desktopDevice: 'disabled' } });
        add('restart: global channel removed when disabled', await waitFor(async () => !(await channel('global:desktop'))));
        return;
      }

      // ---- A. devices (lists only: nothing is opened)
      const dev = await req<AudioDevices>('audio.devices');
      const real = (l: { id: string }[]) => l.filter((d) => d.id !== 'default').length;
      add(
        'device lists read (no device opened)',
        Array.isArray(dev.inputs) && Array.isArray(dev.outputs) && dev.monitoring[0]?.id === 'default',
        `inputs ${real(dev.inputs)} outputs ${real(dev.outputs)} monitoring ${dev.monitoring.length} processCapture ${dev.processCapture} monitoringAvailable ${dev.monitoringAvailable} (names not logged)`,
      );
      add('default device entry offered when devices exist', (real(dev.inputs) === 0 || dev.inputs[0].id === 'default') && (real(dev.outputs) === 0 || dev.outputs[0].id === 'default'));
      const a0 = await req<AudioData>('audio.list');
      add('global devices off by default (privacy)', a0.global.desktop === 'disabled' && a0.global.mic === 'disabled' && !a0.channels.some((c) => c.role));

      // ---- B. real levels, volume, mute (test tone)
      await req('audio.setVolume', { id: toneId, volumeDb: 0 });
      await req('audio.setMuted', { id: toneId, muted: false });
      const base = await level(toneId);
      add('tone: real L/R levels', base.n > 5 && base.l > -30 && base.r > -30 && Math.abs(base.l - base.r) < 1, fmt(base));
      await req('audio.setVolume', { id: toneId, volumeDb: -20 });
      const v20 = await level(toneId);
      add('volume -20 dB lowers the level by ~20 dB', Math.abs(base.l - v20.l - 20) < 3, `${fmt(base)} -> ${fmt(v20)}`);
      await req('audio.setVolume', { id: toneId, volumeDb: 0 });
      await req('audio.setMuted', { id: toneId, muted: true });
      // libobs' meter keeps showing a muted source's own level (obs-audio-controls.c,
      // volmeter_source_data_received); the output silence is checked in the
      // "sync" recordings, which start with the tone muted (ffmpeg silencedetect).
      const muted = await level(toneId);
      add('mute: channel muted, meter shows the source level (libobs design)', (await channel(toneId))?.muted === true && Math.abs(muted.l - base.l) < 1.5, fmt(muted));
      await req('audio.setMuted', { id: toneId, muted: false });

      // ---- C. advanced properties
      await req('audio.setAdvanced', { id: toneId, balance: 0 });
      const left = await level(toneId);
      add('balance 0 = left only (right silent)', left.r < -60 && left.l > base.l - 4, fmt(left));
      await req('audio.setAdvanced', { id: toneId, balance: 1 });
      const right = await level(toneId);
      add('balance 1 = right only (left silent)', right.l < -60 && right.r > base.r - 4, fmt(right));
      await req('audio.setAdvanced', { id: toneId, balance: 0.5 });
      await req('audio.setAdvanced', { id: toneId, mono: true });
      const mono = await level(toneId);
      add('mono: same level on both sides', Math.abs(mono.l - mono.r) < 0.5 && (await channel(toneId))?.mono === true, fmt(mono));
      await req('audio.setAdvanced', { id: toneId, mono: false });
      await req('audio.setAdvanced', { id: toneId, syncOffsetMs: 200 });
      add('sync offset read back (200 ms)', (await channel(toneId))?.syncOffsetMs === 200);
      await req('audio.setAdvanced', { id: toneId, syncOffsetMs: -950 });
      add('sync offset minimum (-950 ms) accepted', (await channel(toneId))?.syncOffsetMs === -950);
      await refused('sync offset above 20000 ms refused', 'audio.setAdvanced', { id: toneId, syncOffsetMs: 20001 }, 'invalid');
      await refused('balance above 1 refused', 'audio.setAdvanced', { id: toneId, balance: 1.2 }, 'invalid');
      await refused('track 7 refused', 'audio.setAdvanced', { id: toneId, tracks: [{ track: 7 }] }, 'invalid');
      await req('audio.setAdvanced', { id: toneId, syncOffsetMs: 0, tracks: [{ track: 1 }, { track: 2 }] });
      add('tracks read back (1,2)', (await channel(toneId))?.tracks.map((x) => x.track).join(',') === '1,2');
      await req('audio.setAdvanced', { id: toneId, tracks: [{ track: 1 }] });
      // Monitoring: only with the volume at -inf (libobs monitoring ignores mute, applies the volume): silent.
      await req('audio.setVolume', { id: toneId, volumeDb: -96 });
      await req('audio.setAdvanced', { id: toneId, monitoring: true });
      const mon = await channel(toneId);
      add('monitoring on (volume -inf, nothing audible)', mon?.monitoring === true, `monitoring device ${(await req<AudioData>('audio.list')).monitoringDevice === 'default' ? 'default' : 'set'}`);
      await req('audio.setAdvanced', { id: toneId, monitoring: false });
      add('monitoring off', (await channel(toneId))?.monitoring === false);
      await req('audio.setVolume', { id: toneId, volumeDb: 0 });

      // ---- D. filters (tone)
      const fl0 = await filters(toneId);
      const types = fl0.types ?? [];
      add(
        'filter types of this runtime',
        ['gain_filter', 'noise_suppress_filter_v2', 'noise_gate_filter', 'compressor_filter', 'limiter_filter'].every((x) => types.find((t) => t.id === x)?.available),
        types.map((t) => `${t.id}=${t.available ? 'yes' : 'no'}`).join(' '),
      );
      await req('filter.add', { sourceId: toneId, type: 'gain_filter', name: 'Gain' });
      await setFilter(toneId, 'Gain', { db: -20 });
      const g20 = await level(toneId);
      add('gain filter -20 dB lowers the level', Math.abs(base.l - g20.l - 20) < 3, fmt(g20));
      await req('filter.update', { sourceId: toneId, name: 'Gain', enabled: false });
      const gOff = await level(toneId);
      add('disabled filter has no effect', Math.abs(base.l - gOff.l) < 1.5, fmt(gOff));
      await req('filter.remove', { sourceId: toneId, name: 'Gain' });

      await req('filter.add', { sourceId: toneId, type: 'limiter_filter', name: 'Limiter' });
      await setFilter(toneId, 'Limiter', { threshold: -24 });
      const lim = await level(toneId, 900);
      add('limiter -24 dB caps the peak', lim.pl < -22.5 && lim.pl > -27, `${fmt(lim)} (tone peak ${base.pl.toFixed(1)})`);
      await req('filter.remove', { sourceId: toneId, name: 'Limiter' });

      await req('filter.add', { sourceId: toneId, type: 'compressor_filter', name: 'Compressor' });
      await setFilter(toneId, 'Compressor', { threshold: -30, ratio: 10, output_gain: 0 });
      const comp = await level(toneId, 900);
      add('compressor (threshold -30, ratio 10) lowers the level', base.l - comp.l > 6, `${fmt(base)} -> ${fmt(comp)}`);
      await req('filter.remove', { sourceId: toneId, name: 'Compressor' });

      await req('filter.add', { sourceId: toneId, type: 'noise_gate_filter', name: 'Gate' });
      await setFilter(toneId, 'Gate', { open_threshold: -4, close_threshold: -6 });
      const gate = await level(toneId, 900);
      add('noise gate above the tone level closes (silence)', gate.l < -60, fmt(gate));
      await setFilter(toneId, 'Gate', { open_threshold: -40, close_threshold: -50 });
      const gateOpen = await level(toneId, 900);
      add('noise gate below the tone level stays open', Math.abs(base.l - gateOpen.l) < 2, fmt(gateOpen));
      await req('filter.remove', { sourceId: toneId, name: 'Gate' });

      await req('filter.add', { sourceId: toneId, type: 'noise_suppress_filter_v2', name: 'Noise suppression' });
      const ns = await req<SourceProperties>('source.getProperties', { sourceId: toneId, filter: 'Noise suppression' });
      add('noise suppression: added, properties readable (effect not measured)', ns.properties.length > 0, ns.properties.map((p) => p.name).join(','));
      await req('filter.add', { sourceId: toneId, type: 'expander_filter', name: 'Expander' });
      let fl = await filters(toneId);
      add('filters listed in order of application', fl.filters.map((f) => f.name).join('|') === 'Noise suppression|Expander');
      await req('filter.update', { sourceId: toneId, name: 'Expander', index: 0 });
      fl = await filters(toneId);
      add('filter moved to the top', fl.filters[0]?.name === 'Expander');
      await refused('unsupported filter type refused', 'filter.add', { sourceId: toneId, type: 'nvidia_audiofx_filter', name: 'x' }, 'unsupported_type');
      await refused('duplicate filter name refused', 'filter.add', { sourceId: toneId, type: 'gain_filter', name: 'Expander' }, 'name_taken');
      await refused('filter of a missing source refused', 'filter.list', { sourceId: 'no-such-source' }, 'not_found');
      await req('filter.remove', { sourceId: toneId, name: 'Expander' });
      await req('filter.remove', { sourceId: toneId, name: 'Noise suppression' });
      add('filters removed (count 0)', (await channel(toneId))?.filters === 0);

      // ---- E. global channels with a device Windows does not have (nothing is captured)
      const prof = await activeProfile();
      await req('config.update', { kind: 'audioPreset', id: prof.audioPresetId, data: { desktopDevice: MISSING_DESKTOP } });
      const appeared = await waitFor(async () => (await channel('global:desktop'))?.device?.status === 'not_found');
      add('global desktop channel on a missing device: shown as not found', appeared, (await channel('global:desktop'))?.device?.status ?? 'no channel');
      await req('audio.setVolume', { id: 'global:desktop', volumeDb: -6 });
      await req('filter.add', { sourceId: 'global:desktop', type: 'limiter_filter', name: 'Limiter' });
      await refused('global channel device not changed through source properties', 'source.setProperties', { sourceId: 'global:desktop', settings: { device_id: 'default' } }, 'global_device');
      const saved = await waitFor(async () => {
        const c = await config();
        const ap = c.items.audioPreset.find((x) => x.id === prof.audioPresetId) as unknown as { channels?: { desktop?: { volumeDb?: number; filters?: unknown[] } } };
        return Math.abs((ap.channels?.desktop?.volumeDb ?? 0) + 6) < 0.1 && ap.channels?.desktop?.filters?.length === 1;
      }, 20, 300);
      add('global channel state saved in the audio preset', saved);
      await refused('control characters in a device id refused', 'config.update', { kind: 'audioPreset', id: prof.audioPresetId, data: { micDevice: 'bad\nid' } }, 'invalid');

      // ---- F. audio sources (scene): types, missing device, program capture without a program
      const stypes = (await req<{ types: SourceType[] }>('source.types')).types;
      const tIn = stypes.find((x) => x.category === 'audioInput');
      const tProc = stypes.find((x) => x.category === 'audioProcess');
      add('audio source types offered', !!tIn?.available && !tIn.deferred && !!stypes.find((x) => x.category === 'audioOutput')?.available, `process capture ${tProc?.available ? 'available' : 'not available'}`);
      const scene = await req<{ sceneId: string }>('scene.create', { name: 'Audio test scene' });
      const mic = await req<{ sourceId: string; itemId: number }>('source.create', { sceneId: scene.sceneId, type: tIn?.id ?? 'wasapi_input_capture', name: 'Missing mic', settings: { device_id: MISSING_MIC } });
      const micCh = await waitFor(async () => (await channel(mic.sourceId))?.device?.status === 'not_found');
      add('audio input source on a missing device: mixer shows not found', micCh, (await channel(mic.sourceId))?.device?.status ?? 'no channel');
      await refused('audio input without a device refused', 'source.create', { sceneId: scene.sceneId, type: tIn?.id ?? 'wasapi_input_capture', name: 'x' }, 'invalid');
      if (tProc?.available) {
        const proc = await req<{ sourceId: string; itemId: number }>('source.create', { sceneId: scene.sceneId, type: tProc.id, name: 'Program audio' });
        const pp = await req<SourceProperties>('source.getProperties', { sourceId: proc.sourceId });
        add('program audio source without a program: created, window list readable', pp.properties.some((p) => p.name === 'window'));
        await req('source.remove', { sceneId: scene.sceneId, itemId: proc.itemId });
      } else {
        add('program audio capture not available on this Windows (skipped)', true);
      }
      await req('scene.remove', { sceneId: scene.sceneId });
      add('audio source channel removed with its scene', !(await channel(mic.sourceId)));

      // ---- G. recording settings
      const chk = await req<FolderCheck>('recording.check');
      add('recording folder check', chk.exists && chk.writable && chk.freeBytes > 0, `free ${(chk.freeBytes / 1024 ** 3).toFixed(1)} GB`);
      await refused('relative recording folder refused', 'settings.set', { recordingFolder: 'relative/dir' }, 'invalid');
      const custom = `${recDir}/custom-rec`;
      await req('settings.set', { recordingFolder: custom });
      const chk2 = await req<FolderCheck>('recording.check');
      add('recording folder setting used', chk2.folder === custom && chk2.isDefault === false, `${chk2.folder} exists ${chk2.exists}`);

      for (const f of ['mkv', 'mp4', 'fragmented_mp4', 'mov', 'fragmented_mov'] as const) {
        // eslint-disable-next-line no-await-in-loop -- one recording after another
        await updateRec({ container: f, fileNamePattern: `fmt-${f}-%H%M%S`, encoderMode: 'own', video: { encoder: 'nvenc', rateControl: 'cbr' }, audio: { tracks: [{ track: 1 }, { track: 2 }] } });
        // eslint-disable-next-line no-await-in-loop
        const r = await record(2500);
        const ext = f === 'mkv' ? '.mkv' : f.endsWith('mov') ? '.mov' : '.mp4';
        add(`recording ${f}: started and stopped, file ${ext}`, r.ok && r.path.endsWith(ext) && r.path.startsWith(custom), r.path.split('/').pop() ?? '');
        void say(`AUDIOTEST FILE ${r.path} format=${f} tracks=2 tone=track1`);
      }

      // Encoders: x264, constant quality, and what the runtime does not have.
      await updateRec({ container: 'mkv', fileNamePattern: 'enc-x264-%H%M%S', video: { encoder: 'x264', rateControl: 'cbr', bitrateKbps: 4000 }, audio: { tracks: [{ track: 1 }] } });
      const rx = await record(2500);
      add('recording with x264 (CPU)', rx.ok, rx.path.split('/').pop() ?? '');
      void say(`AUDIOTEST FILE ${rx.path} format=mkv tracks=1 encoder=x264`);
      await updateRec({ fileNamePattern: 'enc-cq-%H%M%S', video: { encoder: 'nvenc', rateControl: 'cqp', cqLevel: 20 } });
      const rq = await record(2500);
      add('recording NVENC constant quality (CQ 20)', rq.ok && (await outputs()).recording?.profile?.includes('CQ 20') === true, (await outputs()).recording?.profile ?? '');
      void say(`AUDIOTEST FILE ${rq.path} format=mkv tracks=1 encoder=nvenc-cq20`);
      const caps = s0.capabilities?.videoEncoders ?? [];
      add('video encoders of this runtime', caps.length > 0, caps.map((c) => c.kind).join(','));
      if (caps.some((c) => c.kind === 'av1')) await refused('AV1 in MOV refused', 'config.update', { kind: 'recordingPreset', id: (await recordingPreset()).id, data: { container: 'mov', video: { encoder: 'av1' } } }, 'format_codec');
      else await refused('encoder the runtime does not have refused (AV1)', 'config.update', { kind: 'recordingPreset', id: (await recordingPreset()).id, data: { video: { encoder: 'av1' } } }, 'encoder_unavailable');

      // File name collision: the second file gets " (2)".
      await updateRec({ fileNamePattern: 'collide-test', video: { rateControl: 'cbr' } });
      const c1 = await record(1200);
      const c2 = await record(1200);
      add('same file name: second recording gets " (2)"', c1.path.endsWith('/collide-test.mkv') && c2.path.endsWith('/collide-test (2).mkv'), `${c1.path.split('/').pop()} / ${c2.path.split('/').pop()}`);

      // Muted output: a recording with the tone muted the whole time (ffmpeg: silent track).
      await req('audio.setMuted', { id: toneId, muted: true });
      await updateRec({ fileNamePattern: 'muted-%H%M%S', audio: { tracks: [{ track: 1 }] } });
      const rm = await record(2500);
      await req('audio.setMuted', { id: toneId, muted: false });
      add('recording with the tone muted made', rm.ok);
      void say(`AUDIOTEST MUTED file=${rm.path}`);

      // Sync offset in a file: a media clip with a white flash and a beep at the
      // same moment (assets/sync-flash.mkv, 3 s loop). The offset moves the
      // source's sound against its own picture; ffmpeg measures flash -> beep in
      // the recording (0 ms vs +1000 ms). Mute or visibility cannot show it:
      // libobs applies them when mixing, after the delay. The tone is muted
      // meanwhile so only the beep is heard.
      const toneProps = await req<SourceProperties>('source.getProperties', { sourceId: toneId });
      const tonePath = String((toneProps.properties.find((p) => p.name === 'local_file') as { value?: string } | undefined)?.value ?? '');
      const clip = `${tonePath.slice(0, tonePath.lastIndexOf('/'))}/sync-flash.mkv`;
      const sceneNow = (await state()).scenes?.currentSceneId ?? '';
      await req('audio.setMuted', { id: toneId, muted: true });
      for (const offset of [0, 1000]) {
        // eslint-disable-next-line no-await-in-loop
        const flash = await req<{ sourceId: string; itemId: number }>('source.create', {
          sceneId: sceneNow,
          type: 'ffmpeg_source',
          name: `Sync clip ${offset}`,
          settings: { is_local_file: true, local_file: clip, looping: true },
        });
        // eslint-disable-next-line no-await-in-loop
        await req('audio.setAdvanced', { id: flash.sourceId, syncOffsetMs: offset, tracks: [{ track: 1 }] });
        // eslint-disable-next-line no-await-in-loop
        await updateRec({ fileNamePattern: `sync-${offset}-%H%M%S` });
        // eslint-disable-next-line no-await-in-loop
        await sleep(2500); // the offset settles in the stream
        // eslint-disable-next-line no-await-in-loop
        const rs = await record(7000);
        add(`sync offset ${offset} ms: clip recording made`, rs.ok);
        void say(`AUDIOTEST SYNC offset=${offset} file=${rs.path}`);
        // eslint-disable-next-line no-await-in-loop
        await req('source.remove', { sceneId: sceneNow, itemId: flash.itemId });
      }
      await req('audio.setMuted', { id: toneId, muted: false });

      // Track separation: tone on track 1 only, file with tracks 1 and 2.
      await updateRec({ fileNamePattern: 'tracks-%H%M%S', audio: { tracks: [{ track: 1 }, { track: 2 }] } });
      const rt = await record(3000);
      add('two-track recording made (tone only on track 1)', rt.ok);
      void say(`AUDIOTEST TRACKS file=${rt.path} tone=track1 silent=track2`);

      // ---- encoder sharing with a stream, independent stop (local test server)
      const out0 = await outputs();
      const localA = out0.outputs.find((o) => o.name.startsWith('Local A'));
      if (!localA) {
        add('Local A output present', false);
      } else {
        await updateRec({ fileNamePattern: 'shared-%H%M%S', encoderMode: 'stream', streamPresetId: localA.id, audio: { tracks: [{ track: 1 }] } });
        await req('output.start', { id: localA.id });
        const aOn = await waitFor(async () => (await outputs()).outputs.find((o) => o.id === localA.id)?.state === 'Streaming', 60, 250);
        await startRec();
        await waitFor(async () => (await recState()) === 'Streaming', 60, 200);
        await sleep(2000);
        let o = await outputs();
        add('recording shares the stream encoder', aOn && o.recording?.videoShared === true && o.outputs.find((x) => x.id === localA.id)?.videoShared === true, `REC shared ${o.recording?.videoShared} encoder ${o.recording?.videoEncoder}`);
        await req('recording.stop');
        await waitFor(async () => (await recState()) === 'Idle', 120, 250);
        await sleep(1500);
        o = await outputs();
        const a1 = o.outputs.find((x) => x.id === localA.id);
        add('stopping the recording keeps the stream running', a1?.state === 'Streaming' && (a1?.droppedFrames ?? 1) === 0, `A ${a1?.state} dropped ${a1?.droppedFrames}`);
        void say(`AUDIOTEST FILE ${o.recording?.path} format=mkv tracks=1 encoder=shared`);
        // Own encoder while streaming, then stop the stream first.
        await updateRec({ fileNamePattern: 'own-%H%M%S', encoderMode: 'own', video: { encoder: 'nvenc', rateControl: 'cbr', bitrateKbps: 8000 } });
        await startRec();
        await waitFor(async () => (await recState()) === 'Streaming', 60, 200);
        await sleep(1500);
        o = await outputs();
        add('own recording encoder while streaming (not shared)', o.recording?.videoShared === false, `REC ${o.recording?.videoEncoder} shared ${o.recording?.videoShared}`);
        await refused('recording preset change while recording refused', 'config.update', { kind: 'recordingPreset', id: (await recordingPreset()).id, data: { container: 'mp4' } }, 'recording_on');
        await refused('recording folder change while recording refused', 'settings.set', { recordingFolder: recDir }, 'recording_on');
        await req('output.stop', { id: localA.id });
        await waitFor(async () => (await outputs()).outputs.find((x) => x.id === localA.id)?.state === 'Idle', 120, 250);
        await sleep(1500);
        o = await outputs();
        add('stopping the stream keeps the recording running', o.recording?.state === 'Streaming', `REC ${o.recording?.state} frames ${o.recording?.frames}`);
        await req('recording.stop');
        await waitFor(async () => (await recState()) === 'Idle', 120, 250);
        void say(`AUDIOTEST FILE ${(await outputs()).recording?.path} format=mkv tracks=1 encoder=own-while-stream`);
        // Stream preset audio track 2 (tone is on track 1 only): the stream still starts.
        await req('config.update', { kind: 'streamPreset', id: localA.id, data: { audio: { track: 2 } } });
        await req('output.start', { id: localA.id });
        const t2 = await waitFor(async () => (await outputs()).outputs.find((x) => x.id === localA.id)?.state === 'Streaming', 60, 250);
        await req('output.stop', { id: localA.id });
        await waitFor(async () => (await outputs()).outputs.find((x) => x.id === localA.id)?.state === 'Idle', 120, 250);
        await req('config.update', { kind: 'streamPreset', id: localA.id, data: { audio: { track: 1 } } });
        add('stream on audio track 2 starts and stops', t2);
      }

      // ---- failures: folder that cannot exist (below a file)
      await updateRec({}); // waits until the last recording session is released
      const st = await req<AppSettings>('settings.get');
      await req('settings.set', { recordingFolder: `${custom}/collide-test.mkv/inside-a-file` }).catch(() => undefined);
      const custom2 = (await req<AppSettings>('settings.get')).recordingFolder ?? '';
      if (custom2.endsWith('inside-a-file')) {
        await refused('recording into a folder below a file refused', 'recording.start', {}, 'rec_folder');
      } else {
        add('recording into a folder below a file refused', false, 'folder not set');
      }
      await req('settings.set', { recordingFolder: st.recordingFolder ?? '' });

      // ---- state left for the restart check (mode 2)
      await req('audio.setAdvanced', { id: toneId, mono: true, balance: 0.3, syncOffsetMs: 120, tracks: [{ track: 1 }, { track: 3 }] });
      await req('filter.add', { sourceId: toneId, type: 'compressor_filter', name: 'Compressor' });
      await req('filter.add', { sourceId: toneId, type: 'gain_filter', name: 'Gain' });
      await setFilter(toneId, 'Gain', { db: -6 });
      await req('filter.update', { sourceId: toneId, name: 'Gain', enabled: false });
      await updateRec({ container: 'mkv', fileNamePattern: 'rec-%Y%m%d-%H%M%S', encoderMode: 'own', video: { encoder: 'nvenc', rateControl: 'cqp', cqLevel: 20 }, audio: { tracks: [{ track: 1 }, { track: 2 }] } });
      await req('settings.set', { recordingFolder: custom });
      await sleep(2500); // the host saves within 1 s
      add('state for the restart check saved', true);
    };

    void run()
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(async () => {
        offLevel();
        const failed = log.filter((s) => !s.ok).length;
        await say(`AUDIOTEST RESULT ${failed === 0 ? 'ok' : 'FAIL'} ${log.length - failed}/${log.length}`);
        setDone(true);
        if (new URLSearchParams(window.location.search).get('autoQuit') === '1') void bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
      });
  }, [bridge, mode]);

  return (
    <div className="scene-test" ref={ref} data-testid="audio-test">
      <strong>audioTest {mode}</strong> {done ? 'done' : 'running…'}
      <ul className="small">
        {steps.map((s, i) => (
          <li key={i} className={s.ok ? '' : 'output__error'}>
            {s.ok ? 'PASS' : 'FAIL'} {s.name}
            {s.detail ? ` — ${s.detail}` : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}
