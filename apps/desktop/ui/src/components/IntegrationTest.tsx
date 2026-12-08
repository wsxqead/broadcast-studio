import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { useOcclusion } from '../app/occlusion';
import { BridgeError } from '../protocol/bridge';
import type {
  Command,
  ConfigSnapshot,
  DockList,
  EngineState,
  FilterList,
  HotkeyState,
  OutputsData,
  ProfileDoc,
  RecordingPresetDoc,
  SourceProperties,
  SourceType,
} from '../protocol/types';

/**
 * Diagnostics only (dev server, ?integrationTest=1|2): Phase 5.6 integration
 * scenario through the real host. It is driven together with
 * tests/harness/desktop/run-integration.py, which
 *   - receives the streams again from the local test servers (ffmpeg) when this
 *     page writes "INTEG CAPTURE <label> <seconds> <targets>" to the host log,
 *   - stops/starts one of its own local servers on "INTEG KILL|RESTART <A|B|C>",
 *   - analyses captures and recordings and samples process metrics.
 * 1: output integration (about 8 minutes): 3 targets + recording, scene changes,
 *    fade, move/size/rotate, video and audio filters, mute, tracks, sync clip,
 *    browser source, 2 docks, editor overlay, individual stop/start, a failing
 *    server and reconnect, recording independence (shared/own encoder).
 * 2: soak (&minutes=N, default 60): the same set-up, then a change every 20 s
 *    (scene fade, item edit, filter on/off, mute, dock reload), a single target
 *    stopped/started every 5 minutes, a recording restart every 15 minutes, and
 *    a capture of all targets every 10 minutes.
 * Only synthetic content and local pages are used. No microphone/camera/screen.
 * Not translated (test tool).
 */
let started = false; // React StrictMode runs effects twice in dev

const RED = 0xff0000ff;
const GREEN = 0xff00ff00;
const BLUE = 0xffff0000;
const YELLOW = 0xff00ffff;
const CW = 1920;
const CH = 1080;

export function IntegrationTest({ mode, minutes }: { mode: number; minutes: number }) {
  const { bridge } = useApp();
  const [steps, setSteps] = useState<string[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  useOcclusion(ref, true);

  useEffect(() => {
    if (started) return;
    started = true;
    let pass = 0;
    let fail = 0;
    const say = (text: string) => bridge.request('diag.log', { text: text.slice(0, 1900) }).catch(() => undefined);
    const add = (name: string, ok: boolean, detail = '') => {
      if (ok) pass += 1;
      else fail += 1;
      setSteps((s) => [...s.slice(-30), `${ok ? 'PASS' : 'FAIL'} ${name}`]);
      void say(`INTEGTEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
    };
    const req = <T,>(cmd: Command, params: Record<string, unknown> = {}) => bridge.request<T>(cmd, params, 30000);
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const waitFor = async (pred: () => Promise<boolean> | boolean, tries = 60, ms = 250) => {
      for (let i = 0; i < tries; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- polling on purpose
        if (await pred()) return true;
        // eslint-disable-next-line no-await-in-loop
        await sleep(ms);
      }
      return false;
    };
    const retryBusy = async <T,>(fn: () => Promise<T>, busy: string) => {
      for (let i = 0; ; i += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop -- retry while the last session is released
          return await fn();
        } catch (e) {
          if (!(e instanceof BridgeError && e.message.startsWith(busy)) || i >= 30) throw e;
          // eslint-disable-next-line no-await-in-loop
          await sleep(250);
        }
      }
    };
    const state = () => req<EngineState>('engine.getState');
    const outputs = () => req<OutputsData>('output.list');
    const out = async (letter: string) => (await outputs()).outputs.find((o) => o.name.startsWith(`Local ${letter}`));
    const outState = async (letter: string) => (await out(letter))?.state;
    const config = () => req<ConfigSnapshot>('config.list');
    const recPreset = async () => {
      const c = await config();
      const p = c.items.profile.find((x) => x.id === c.activeProfileId) as ProfileDoc;
      return c.items.recordingPreset.find((r) => r.id === p.recordingPresetId) as RecordingPresetDoc;
    };
    const updateRec = async (data: Record<string, unknown>) => {
      const id = (await recPreset()).id;
      return retryBusy(() => req('config.update', { kind: 'recordingPreset', id, data }), 'recording_on|');
    };
    const startRec = () => retryBusy(() => req<{ path: string }>('recording.start'), 'rec_busy|');
    const stopRec = async () => {
      await req('recording.stop');
      await waitFor(async () => (await outputs()).recording?.state === 'Idle', 120, 250);
    };
    // Markers for the orchestrator (it follows the host log).
    const capture = async (label: string, seconds: number, targets: string, during?: () => Promise<void>) => {
      await say(`INTEG CAPTURE ${label} ${seconds} ${targets}`);
      await sleep(1800); // the receivers connect
      if (during) await during();
      await sleep(seconds * 1000 - 1500);
      await sleep(1700); // the capture ends and the file is closed
    };
    const settled = () => waitFor(async () => !(await state()).scenes?.transitioning, 80, 250);
    const startOut = (letter: string) => out(letter).then((o) => req('output.start', { id: o!.id }));
    const stopOut = (letter: string) => out(letter).then((o) => req('output.stop', { id: o!.id }));
    const streaming = async (letters: string[]) => {
      for (const l of letters) {
        // eslint-disable-next-line no-await-in-loop
        if (!(await waitFor(async () => (await outState(l)) === 'Streaming', 120, 250))) return false;
      }
      return true;
    };

    // 3: dock checks not covered by dockTest: TLS certificate error, dock browser process failure.
    const dockExtra = async () => {
      const q = new URLSearchParams(window.location.search);
      const tls = q.get('tlsOrigin') ?? 'https://127.0.0.1:8443';
      const origin = q.get('probeOrigin') ?? 'http://localhost:5173';
      let docks = await req<DockList>('dock.list');
      const byId = (id: string) => docks.docks.find((d) => d.id === id);
      const refresh = async () => {
        docks = await req<DockList>('dock.list');
      };
      const ok = await req<DockList & { id: string }>('dock.create', { name: 'X-ok', url: `${origin}/test-pages/dock-probe.html?page=1`, side: 'right', visible: true });
      const bad = await req<DockList & { id: string }>('dock.create', { name: 'X-tls', url: `${tls}/`, side: 'left', visible: true });
      docks = bad;
      const failed = await waitFor(async () => {
        await refresh();
        return byId(bad.id)?.status === 'failed';
      }, 120, 250);
      const bd = byId(bad.id);
      add('TLS certificate error: the dock does not load the page', failed && bd?.status !== 'loaded', `status ${bd?.status} error ${bd?.error} blocked ${bd?.blocked}x${bd?.blockedCount}`);
      add('TLS error is reported as a certificate problem', /cert|tls|ssl/i.test(`${bd?.error} ${bd?.blocked}`), `${bd?.error}/${bd?.blocked}`);
      add('the good dock is unaffected by the failing one', await waitFor(async () => {
        await refresh();
        return byId(ok.id)?.status === 'loaded';
      }, 60, 250));
      const info = await req<{ browserPid: number }>('dock.diag', { action: 'info' });
      add('dock browser process known', info.browserPid > 0, `pid ${info.browserPid}`);
      await say(`INTEG DOCKPID ${info.browserPid}`);
      const killed = await req<{ terminated: number }>('dock.diag', { action: 'crashBrowser' });
      add('dock browser process ended (own child msedgewebview2 only)', killed.terminated === 1, `terminated ${killed.terminated}`);
      const crashed = await waitFor(async () => {
        await refresh();
        return docks.docks.filter((d) => d.live === false || d.status === 'crashed').length >= 2 && byId(ok.id)?.status === 'crashed';
      }, 60, 250);
      add('docks report the browser failure (crashed / browser_exited)', crashed, docks.docks.map((d) => `${d.name}:${d.status}/${d.error}`).join(' '));
      const st = await state();
      add('control UI and engine unaffected by the dock browser failure', st.ready && !!st.scenes, '');
      await req('dock.navigate', { id: ok.id, action: 'reload' });
      const back = await waitFor(async () => {
        await refresh();
        return byId(ok.id)?.status === 'loaded';
      }, 120, 250);
      add('reload creates a new browser and recovers the dock', back, `${byId(ok.id)?.status}`);
      const info2 = await req<{ browserPid: number }>('dock.diag', { action: 'info' });
      add('a new dock browser process runs', info2.browserPid > 0 && info2.browserPid !== info.browserPid, `pid ${info.browserPid} -> ${info2.browserPid}`);
      for (const id of [ok.id, bad.id]) await req('dock.remove', { id }); // eslint-disable-line no-await-in-loop
      add('docks removed', (await req<DockList>('dock.list')).docks.every((d) => d.id !== ok.id && d.id !== bad.id));
    };

    // 4: global shortcut conflict (another program of the harness already owns Ctrl+Alt+Shift+F10) and release at exit.
    const hotkeyConflict = async () => {
      const sc = (await state()).scenes!;
      const target = sc.scenes.find((s) => s.id !== sc.currentSceneId)?.id ?? sc.currentSceneId;
      const bindings = [
        { action: 'scene.select', arg: target, code: 'F10', ctrl: true, alt: true, shift: true, global: true },
        { action: 'record.stop', code: 'F11', ctrl: true, alt: true, shift: true, global: true },
      ];
      const set = await req<HotkeyState>('hotkey.set', { bindings });
      add('global chord owned by another program is reported as taken', set.results[0]?.status === 'taken', JSON.stringify(set.results));
      add('the free global chord is registered', set.results[1]?.status === 'ok' && set.registered === 1, `registered ${set.registered}`);
      add('the taken binding is still saved (not silently dropped)', set.bindings.length === 2);
      await say('INTEG HOTKEYS registered F11 chord (Ctrl+Alt+Shift+F11) by the app');
      await sleep(1500);
    };

    const run = async () => {
      if (mode === 4) {
        await hotkeyConflict();
        await say('INTEG DONE');
        return;
      }
      if (mode === 3) {
        await dockExtra();
        await say('INTEG DONE');
        return;
      }
      const types = (await req<{ types: SourceType[] }>('source.types')).types;
      const colorType = types.find((t) => t.category === 'color')!.id;
      const browserType = types.find((t) => t.category === 'browser')?.id;
      const mediaType = 'ffmpeg_source';
      const s0 = await state();
      const tone = s0.audio?.channels.find((c) => c.sourceType === 'ffmpeg_source');
      if (!tone) {
        add('test tone channel present', false, 'no media channel in the mixer');
        return;
      }
      const toneProps = await req<SourceProperties>('source.getProperties', { sourceId: tone.id });
      const tonePath = String((toneProps.properties.find((p) => p.name === 'local_file') as { value?: string } | undefined)?.value ?? '');
      const clip = `${tonePath.slice(0, tonePath.lastIndexOf('/'))}/sync-flash.mkv`;
      const htmlPath = String(
        ((await req<SourceProperties>('source.getProperties', { sourceId: 'browser' })).properties.find((p) => p.name === 'local_file') as { value: string } | undefined)?.value ?? '',
      );

      // ---- scenes: I-1 (colours at known places + browser page + tone), I-2 (yellow box), I-SYNC (sync clip)
      const mkScene = async (name: string) => (await req<{ sceneId: string }>('scene.create', { name })).sceneId;
      const s1 = await mkScene('I-1');
      const s2 = await mkScene('I-2');
      const sSync = await mkScene('I-SYNC');
      await req('scene.select', { sceneId: s1 });
      const mk = (scene: string, name: string, color: number, w: number, h: number) =>
        req<{ sourceId: string; itemId: number }>('source.create', { sceneId: scene, type: colorType, name, settings: { color, width: w, height: h } });
      const place = (scene: string, itemId: number, x: number, y: number) => req('source.setTransform', { sceneId: scene, itemId, x, y });
      await mk(s1, 'I-bg', 0xff000000, CW, CH);
      const r = await mk(s1, 'I-R', RED, 400, 200);
      const g = await mk(s1, 'I-G', GREEN, 400, 200);
      const b = await mk(s1, 'I-B', BLUE, 400, 200);
      await place(s1, r.itemId, 200, 200);
      await place(s1, g.itemId, 1300, 100);
      await place(s1, b.itemId, 300, 700);
      let pageOk = true;
      if (browserType) {
        const br = await req<{ sourceId: string; itemId: number }>('source.create', {
          sceneId: s1,
          type: browserType,
          name: 'I-page',
          settings: { is_local_file: true, local_file: htmlPath, width: 640, height: 360 },
        });
        await place(s1, br.itemId, 1100, 600);
      } else pageOk = false;
      await req('source.addExisting', { sceneId: s1, sourceId: tone.id });
      await mk(s2, 'I-bg2', 0xff000000, CW, CH);
      const y = await mk(s2, 'I-Y', YELLOW, 800, 500);
      await place(s2, y.itemId, 560, 290);
      await req('source.addExisting', { sceneId: s2, sourceId: tone.id });
      await mk(sSync, 'I-bg3', 0xff000000, CW, CH);
      const sc = await req<{ sourceId: string; itemId: number }>('source.create', {
        sceneId: sSync,
        type: mediaType,
        name: 'I-sync',
        settings: { is_local_file: true, local_file: clip, looping: true },
      });
      await place(sSync, sc.itemId, 0, 0);
      await req('audio.setAdvanced', { id: sc.sourceId, tracks: [{ track: 1 }] }); // the clip's beep stays on track 1 as well
      // The tone is muted in the sync scene so only the clip's beep is heard (set while syncing).
      add('scenes I-1, I-2, I-SYNC built', true, `browser source ${pageOk ? 'yes' : 'missing'}`);
      add('browser source available', pageOk);

      // ---- docks (visible, local probe page): they must not show in any output
      const origin = new URLSearchParams(window.location.search).get('probeOrigin') ?? 'http://localhost:5173';
      for (const n of ['I-dock-1', 'I-dock-2']) {
        // eslint-disable-next-line no-await-in-loop
        await req<DockList>('dock.create', { name: n, url: `${origin}/test-pages/dock-probe.html?page=1`, side: n.endsWith('1') ? 'left' : 'right', visible: true });
      }
      await sleep(1500);
      await req('editor.set', { mode: 'edit', snap: false });
      await req('editor.select', { sceneId: s1, itemId: r.itemId }); // the overlay (frame + handles) is drawn in the preview
      await sleep(600);
      const boxes = await req<{ overlayDraws: number }>('diag.checkBoxes');
      add('editor overlay is drawn in the preview', boxes.overlayDraws > 0, `overlay draws ${boxes.overlayDraws}`);

      // ---- outputs: 3 targets + recording (own encoder, tracks 1+2)
      await req('transition.set', { type: 'fade_transition', durationMs: 2000 });
      await updateRec({ fileNamePattern: 'integ-%H%M%S', encoderMode: 'own', audio: { tracks: [{ track: 1 }, { track: 2 }] } });
      await req('audio.setAdvanced', { id: tone.id, tracks: [{ track: 1 }] }); // tone on track 1 only: track 2 must stay silent
      for (const l of ['A', 'B', 'C']) await startOut(l); // eslint-disable-line no-await-in-loop
      const rec1 = await startRec();
      const live = await streaming(['A', 'B', 'C']);
      add('3 targets streaming + recording', live && (await waitFor(async () => (await outputs()).recording?.state === 'Streaming', 40, 250)), (await outputs()).outputs.map((o) => `${o.name}:${o.state}`).join(' '));
      await say(`INTEG FILE rec1 ${rec1.path}`);
      await sleep(3000);

      const dropped = async () => (await outputs()).outputs.map((o) => o.droppedFrames).reduce((a, c) => a + c, 0);
      const allLive = async () => (await streaming(['A', 'B', 'C']));

      if (mode === 1) {
        // 1 baseline
        await capture('base', 8, 'ABC');
        // 2 move / size / rotate (item R)
        await req('source.setTransform', { sceneId: s1, itemId: r.itemId, x: 800, y: 500 });
        await capture('move', 6, 'ABC');
        await req('source.setTransform', { sceneId: s1, itemId: r.itemId, scaleX: 2 });
        await capture('size', 6, 'ABC');
        await req('source.setTransform', { sceneId: s1, itemId: r.itemId, scaleX: 1, rot: 90, x: 900, y: 300 });
        await capture('rotate', 6, 'ABC');
        await req('source.setTransform', { sceneId: s1, itemId: r.itemId, rot: 0, x: 200, y: 200 });
        // 3 video filter: crop right half of G, then off
        await req('filter.add', { sourceId: g.sourceId, type: 'crop_filter', name: 'Crop' });
        await req('source.setProperties', { sourceId: g.sourceId, filter: 'Crop', settings: { relative: true, right: 200 } });
        await capture('crop-on', 6, 'ABC');
        await req('filter.update', { sourceId: g.sourceId, name: 'Crop', enabled: false });
        await capture('crop-off', 6, 'ABC');
        // 4 audio: gain filter -6 dB, mute, unmute
        await req('filter.add', { sourceId: tone.id, type: 'gain_filter', name: 'Gain' });
        await req('source.setProperties', { sourceId: tone.id, filter: 'Gain', settings: { db: -6 } });
        await capture('gain-6', 6, 'ABC');
        await req('filter.remove', { sourceId: tone.id, name: 'Gain' });
        await req('audio.setMuted', { id: tone.id, muted: true });
        await capture('muted', 6, 'ABC');
        await req('audio.setMuted', { id: tone.id, muted: false });
        await capture('unmuted', 6, 'ABC');
        // 5 fade to I-2 (2000 ms): frames in between must show a blend
        await capture('fade', 8, 'ABC', async () => {
          await req('scene.select', { sceneId: s2 });
        });
        await capture('scene2', 5, 'ABC');
        await req('scene.select', { sceneId: s1 });
        await sleep(800);
        add('fade back to I-1 finished', await settled());
        // 6 sync clip scene (cut)
        await req('transition.set', { type: 'cut_transition' });
        await req('audio.setMuted', { id: tone.id, muted: true });
        await req('scene.select', { sceneId: sSync });
        await sleep(1500);
        await capture('sync', 12, 'A');
        await req('audio.setMuted', { id: tone.id, muted: false });
        await req('scene.select', { sceneId: s1 });
        await settled();
        await req('transition.set', { type: 'fade_transition', durationMs: 2000 });
        await sleep(1500);
        // 7 individual stop / start of B: A and C keep running
        await stopOut('B');
        await waitFor(async () => (await outState('B')) === 'Idle', 120, 250);
        const ac = (await outState('A')) === 'Streaming' && (await outState('C')) === 'Streaming';
        await capture('b-stopped', 8, 'AC');
        add('stopping B leaves A and C streaming', ac && (await outState('A')) === 'Streaming' && (await outState('C')) === 'Streaming');
        await startOut('B');
        add('B started again', await streaming(['B']));
        await sleep(2000);
        await capture('b-restarted', 6, 'ABC');
        // 8 failing server B (the orchestrator stops its own server B) and reconnect
        await say('INTEG KILL B');
        const left = await waitFor(async () => !['Streaming'].includes((await outState('B')) ?? ''), 120, 250);
        add('server B gone: B leaves Streaming', left, `B ${await outState('B')}`);
        await sleep(4000);
        const oth = (await outState('A')) === 'Streaming' && (await outState('C')) === 'Streaming';
        add('failing B does not stop A and C', oth, `A ${await outState('A')} C ${await outState('C')}`);
        await say('INTEG RESTART B');
        const back = await waitFor(async () => (await outState('B')) === 'Streaming', 160, 500);
        add('server B back: B reconnects automatically', back, `B ${await outState('B')} reconnects ${(await out('B'))?.reconnects}`);
        if (!back) {
          await stopOut('B').catch(() => undefined);
          await waitFor(async () => (await outState('B')) === 'Idle', 140, 250);
          await startOut('B').catch(() => undefined);
          await streaming(['B']);
        }
        await sleep(2000);
        await capture('after-reconnect', 6, 'ABC');
        // 9 recording independence: recording stop keeps the streams, stream stop keeps the recording
        await stopRec();
        add('stopping the recording keeps all 3 streams', await allLive());
        await updateRec({ fileNamePattern: 'integ-shared-%H%M%S', encoderMode: 'stream', streamPresetId: (await out('A'))!.id, audio: { tracks: [{ track: 1 }] } });
        const rec2 = await startRec();
        await waitFor(async () => (await outputs()).recording?.state === 'Streaming', 60, 250);
        await sleep(2500);
        const o2 = await outputs();
        add('recording shares the encoder of target A', o2.recording?.videoShared === true && o2.outputs.find((o) => o.name === 'Local A')?.videoShared === true);
        await say(`INTEG FILE rec2-shared ${rec2.path}`);
        for (const l of ['A', 'B', 'C']) {
          // eslint-disable-next-line no-await-in-loop
          await stopOut(l);
        }
        await waitFor(async () => (await outputs()).outputs.every((o) => o.state === 'Idle'), 160, 250);
        await sleep(2500);
        add('stopping all streams keeps the recording', (await outputs()).recording?.state === 'Streaming');
        await stopRec();
        add('dropped frames while all of this ran', (await dropped()) < 120, `total ${await dropped()}`);
      } else {
        // ---- soak
        const total = minutes * 60 * 1000;
        const t0 = performance.now();
        let n = 0;
        const speed = Math.max(1, Number(new URLSearchParams(window.location.search).get('speed') ?? 1)); // dry runs only
        let lastCap = t0 - (10 * 60 * 1000) / speed + 30000; // first capture shortly after the start
        let lastCycle = t0;
        let lastRec = t0;
        let cycles = 0;
        let crop = false;
        let muted = false;
        let sceneNow = s1;
        const letters = ['A', 'B', 'C'];
        await say(`INTEG SOAK start minutes=${minutes}`);
        let badRun = 0;
        let healthy = 0;
        let unhealthy = 0;
        while (performance.now() - t0 < total) {
          n += 1;
          const ph = n % 5;
          try {
            if (ph === 0) {
              sceneNow = sceneNow === s1 ? s2 : s1;
              await req('scene.select', { sceneId: sceneNow });
            } else if (ph === 1) {
              await req('source.setTransform', { sceneId: s1, itemId: r.itemId, x: 200 + ((n * 37) % 600), y: 200 + ((n * 23) % 400), rot: (n * 15) % 360 });
            } else if (ph === 2) {
              if (!crop) {
                await req('filter.add', { sourceId: g.sourceId, type: 'crop_filter', name: 'Crop' });
                await req('source.setProperties', { sourceId: g.sourceId, filter: 'Crop', settings: { relative: true, right: 100 } });
                crop = true;
              } else {
                const fl = await req<FilterList>('filter.list', { sourceId: g.sourceId });
                const on = fl.filters.find((f) => f.name === 'Crop')?.enabled;
                await req('filter.update', { sourceId: g.sourceId, name: 'Crop', enabled: !on });
              }
            } else if (ph === 3) {
              muted = !muted;
              await req('audio.setMuted', { id: tone.id, muted });
            } else {
              const d = (await req<DockList>('dock.list')).docks[0];
              if (d) await req('dock.navigate', { id: d.id, action: 'reload' });
            }
          } catch (e) {
            add('soak action', false, `${ph}: ${e instanceof BridgeError ? e.message : String(e)}`);
          }
          const now = performance.now();
          // every 5 minutes: one target stopped and started (rotating)
          if (now - lastCycle > (5 * 60 * 1000) / speed) {
            lastCycle = now;
            const l = letters[cycles % 3];
            cycles += 1;
            await stopOut(l).catch(() => undefined);
            await waitFor(async () => (await outState(l)) === 'Idle', 140, 250);
            await sleep(3000);
            await startOut(l).catch((e) => add('soak: individual start', false, String(e)));
            const ok = await streaming([l]);
            add(`soak: target ${l} stopped and started again`, ok);
          }
          // every 15 minutes: restart the recording (new file)
          if (now - lastRec > (15 * 60 * 1000) / speed) {
            lastRec = now;
            await stopRec();
            const rr = await startRec();
            await waitFor(async () => (await outputs()).recording?.state === 'Streaming', 80, 250);
            await say(`INTEG FILE rec-soak-${Math.round((now - t0) / 60000)}min ${rr.path}`);
          }
          // every 10 minutes: capture all targets
          if (now - lastCap > (10 * 60 * 1000) / speed) {
            lastCap = now;
            await capture(`soak-${Math.round((now - t0) / 60000)}min`, 15, 'ABC');
          }
          // health every step
          const o = await outputs();
          const bad = o.outputs.filter((x) => !['Streaming', 'Idle'].includes(x.state));
          const good = o.outputs.every((x) => x.state === 'Streaming') && o.recording?.state === 'Streaming';
          if (good) {
            healthy += 1;
            badRun = 0;
          } else if ((badRun += 1) >= 2) {
            // two consecutive bad steps (40 s) = a real fault, a single transitional step is not counted
            unhealthy += 1;
            if (unhealthy <= 20) void say(`INTEG SOAK unhealthy ${bad.map((x) => `${x.name}:${x.state}`).join(' ')} rec:${o.recording?.state}`);
          }
          if (n % 15 === 0) void say(`INTEG SOAK t=${Math.round((performance.now() - t0) / 1000)}s healthy=${healthy} unhealthy=${unhealthy} dropped=${await dropped()}`);
          // eslint-disable-next-line no-await-in-loop
          await sleep(20000);
        }
        add('soak finished its full duration', true, `${minutes} min, ${n} steps, healthy ${healthy}, unhealthy ${unhealthy}`);
        add('soak: outputs healthy at every step', unhealthy === 0, `unhealthy ${unhealthy}`);
        add('soak: all targets streaming + recording at the end', (await allLive()) && (await outputs()).recording?.state === 'Streaming');
        add('soak: dropped frames', true, `total ${await dropped()}`);
        await stopRec();
        await say('INTEG SOAK end');
      }
      // finish: stop everything
      for (const l of ['A', 'B', 'C']) await stopOut(l).catch(() => undefined); // eslint-disable-line no-await-in-loop
      await req('recording.stop').catch(() => undefined);
      await waitFor(async () => (await outputs()).outputs.every((o) => o.state === 'Idle') && (await outputs()).recording?.state === 'Idle', 160, 250);
      await say('INTEG DONE');
    };

    run()
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(async () => {
        await say(`INTEGTEST RESULT mode=${mode} pass=${pass} fail=${fail}`);
        await sleep(500);
        if (new URLSearchParams(window.location.search).get('autoQuit') === '1') await bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
      });
  }, [bridge, mode, minutes]);

  return (
    <div ref={ref} className="dev-test-strip" style={{ position: 'fixed', left: 8, bottom: 8, maxWidth: 420, zIndex: 50, fontSize: 11, background: '#000c', color: '#fff', padding: 6 }}>
      <div>integrationTest {mode}</div>
      {steps.map((s, i) => (
        <div key={i}>{s}</div>
      ))}
    </div>
  );
}
