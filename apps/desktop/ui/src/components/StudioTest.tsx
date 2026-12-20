import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { useOcclusion } from '../app/occlusion';
import { BridgeError } from '../protocol/bridge';
import type { Command, EditorState, EngineState, ItemTransform, OutputsData, SourceType, SourcesData, StudioState } from '../protocol/types';

/**
 * Diagnostics only (dev server, ?studioTest=1 or 2): Phase 6.1 studio mode
 * scenario through the real host. Steps go to the host log ("UI: STUDIOTEST ...");
 * with &autoQuit=1 the run ends with app.quit. Not translated (test tool).
 * 1: Preview/Program separation, shared-source report, preview editing (also with
 *    the native editor on the Preview half), mode switch while streaming + recording,
 *    transition + swap, Preview-only edits while on air (frames are checked afterwards
 *    with ffmpeg: tests/harness/desktop/check-studio-frames.py), mode on at exit.
 * 2: after a restart: studio mode, Preview scene and swap restored; removing the
 *    Preview scene; leaving studio mode; quit.
 * Local servers and synthetic colour sources only.
 */
type Step = { name: string; ok: boolean; detail: string };
let started = false; // React StrictMode runs effects twice in dev

const RED = 0xff0000ff; // ABGR
const BLUE = 0xffff0000;
const GREEN = 0xff00ff00;
const YELLOW = 0xff00ffff;
const MAGENTA = 0xffff00ff;

export function StudioTest({ mode }: { mode: number }) {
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
      void say(`STUDIOTEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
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
    const state = () => req<EngineState>('engine.getState');
    const studio = async (): Promise<StudioState> => (await req<StudioState>('studio.get'));
    const items = async (sceneId: string) => (await req<SourcesData>('source.list', { sceneId })).items;
    const sceneId = async (name: string) => (await state()).scenes?.scenes.find((s) => s.name === name)?.id ?? '';
    const waitFor = async (pred: () => Promise<boolean>, tries = 40, ms = 250) => {
      for (let i = 0; i < tries; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- polling the engine on purpose
        if (await pred()) return true;
        // eslint-disable-next-line no-await-in-loop
        await sleep(ms);
      }
      return false;
    };
    const mouse = (kind: 'down' | 'move' | 'up', x: number, y: number) => req('diag.previewInput', { kind, x, y, button: 0, shift: false, ctrl: false, alt: false });
    let sceneEvents = 0;
    const offScene = bridge.on('scene.changed', () => {
      sceneEvents += 1;
    });

    const scenario1 = async () => {
      const types = (await req<{ types: SourceType[] }>('source.types')).types;
      const color = types.find((x) => x.category === 'color')?.id ?? '';
      add('color source type available', !!color, color);
      const mk = async (scene: string, name: string, c: number, w: number, h: number, x = 0, y = 0) => {
        const r = await req<{ sourceId: string; itemId: number }>('source.create', { sceneId: scene, type: color, name, settings: { color: c, width: w, height: h } });
        if (x || y) await req('source.setTransform', { sceneId: scene, itemId: r.itemId, x, y });
        return r;
      };
      const sr = (await req<{ sceneId: string }>('scene.create', { name: 'ST-RED' })).sceneId;
      const sb = (await req<{ sceneId: string }>('scene.create', { name: 'ST-BLUE' })).sceneId;
      await mk(sr, 'ST-red-bg', RED, 1920, 1080);
      await mk(sb, 'ST-blue-bg', BLUE, 1920, 1080);
      const shared = await mk(sr, 'ST-shared', GREEN, 160, 90, 20, 20);
      await req('source.addExisting', { sceneId: sb, sourceId: shared.sourceId });
      await req('scene.select', { sceneId: sr });
      await waitFor(async () => (await state()).scenes?.currentSceneId === sr && !(await state()).scenes?.transitioning);

      // ---- mode off by default; nothing changes for normal mode
      let st = await studio();
      add('studio mode is off at first, no preview scene', !st.enabled && st.previewSceneId === '', JSON.stringify(st));
      await refused('transition refused while studio mode is off', 'studio.transition', {}, 'studio_off');
      await refused('studio.setPreview refused while studio mode is off', 'studio.setPreview', { sceneId: sb }, 'studio_off');

      // ---- turn on: Preview is another scene than Program (safe default)
      await req('studio.set', { enabled: true });
      st = await studio();
      add('studio on: Program stays, Preview is another scene', st.enabled && st.programSceneId === sr && st.previewSceneId !== '' && st.previewSceneId !== sr, JSON.stringify(st));
      add('scene.changed carries the studio state', (await state()).scenes?.studio?.enabled === true);

      // ---- Preview selection does not touch Program
      const before = sceneEvents;
      await req('scene.select', { sceneId: sb });
      st = await studio();
      const s2 = await state();
      add('scene.select picks Preview, Program unchanged', st.previewSceneId === sb && st.programSceneId === sr && s2.scenes?.currentSceneId === sr && !s2.scenes?.transitioning, JSON.stringify(st));
      add('scene.changed announced the Preview change', sceneEvents > before);
      add('edit scene (source list) follows Preview', s2.sources?.sceneId === sb, s2.sources?.sceneId);
      add('shared source reported (1), not live', st.sharedCount === 1 && st.shared[0]?.name === 'ST-shared' && !st.live, JSON.stringify(st.shared));
      await refused('unknown scene refused as Preview', 'studio.setPreview', { sceneId: 'nope' }, 'not_found');

      // ---- Preview == Program is flagged live and cannot transition
      await req('studio.setPreview', { sceneId: sr });
      st = await studio();
      add('Preview == Program: edits are live (flagged)', st.live && st.sharedCount === 0, JSON.stringify(st));
      await refused('transition refused for the same scene', 'studio.transition', {}, 'same_scene');
      await req('studio.setPreview', { sceneId: sb });

      // ---- a scene nested in Program is live too
      const nest = (await req<{ sceneId: string }>('scene.create', { name: 'ST-NEST' })).sceneId;
      await mk(nest, 'ST-nest-dot', MAGENTA, 100, 100, 1700, 900);
      const nestItem = await req<{ itemId: number }>('source.addExisting', { sceneId: sr, sourceId: nest });
      await req('studio.setPreview', { sceneId: nest });
      st = await studio();
      add('Preview nested in Program: edits are live (flagged)', st.live, JSON.stringify(st));
      await req('source.remove', { sceneId: sr, itemId: nestItem.itemId });
      await req('studio.setPreview', { sceneId: sb });
      st = await studio();
      add('after un-nesting: not live', !st.live && st.sharedCount === 1, JSON.stringify(st));
      await req('scene.remove', { sceneId: nest });

      // ---- Preview edits: a new item in Preview only
      const yellow = await mk(sb, 'ST-yellow', YELLOW, 400, 400, 700, 300);
      add('item added to Preview scene', (await items(sb)).some((i) => i.name === 'ST-yellow'));
      add('Program scene items unchanged', !(await items(sr)).some((i) => i.name === 'ST-yellow'));
      await req('source.setVisible', { sceneId: sb, itemId: yellow.itemId, visible: false });
      add('Preview item hidden, Program item list untouched', (await items(sr)).every((i) => i.visible));
      await req('source.setVisible', { sceneId: sb, itemId: yellow.itemId, visible: true });

      // ---- native editor works on the Preview half (automated input)
      await sleep(500);
      await req('editor.set', { mode: 'edit', snap: false });
      await mouse('move', 900, 400);
      await mouse('down', 900, 400);
      await mouse('up', 900, 400);
      const ed = (await state()).editor as EditorState;
      add('click on the Preview half selects the Preview item', ed.sceneId === sb && ed.itemId === yellow.itemId, JSON.stringify(ed));
      await mouse('down', 900, 400);
      for (const dx of [20, 60, 100]) {
        // eslint-disable-next-line no-await-in-loop
        await mouse('move', 900 + dx, 400);
      }
      await mouse('up', 1000, 400);
      const tf = await req<ItemTransform>('source.getTransform', { sceneId: sb, itemId: yellow.itemId });
      add('drag on the Preview half moved the Preview item', Math.abs(tf.x - 800) <= 6, `x=${tf.x} (moved ${tf.x - 700} of 100)`);
      await req('source.setTransform', { sceneId: sb, itemId: yellow.itemId, x: 700, y: 300 });
      add('Program scene stayed untouched by the drag', (await items(sr)).length === 2);
      await req('editor.select', { sceneId: sb, itemId: 0 });

      // ---- on air: two outputs + recording, mode switch, edit in Preview, transition, swap
      const outs = await req<OutputsData>('output.list');
      const a = outs.outputs.find((o) => o.name === 'Local A') ?? outs.outputs[0];
      const b = outs.outputs.find((o) => o.name === 'Local B') ?? outs.outputs[1];
      await req('output.start', { id: a.id });
      if (b) await req('output.start', { id: b.id });
      await req('recording.start');
      const live = await waitFor(async () => {
        const o = await req<OutputsData>('output.list');
        return o.outputs.filter((x) => x.state === 'Streaming').length >= (b ? 2 : 1) && o.recording?.state === 'Streaming';
      }, 80);
      add('live: outputs + recording streaming', live);
      void say(`STUDIOTEST LIVE recording=${(await req<OutputsData>('output.list')).recording?.path ?? ''}`);
      if (live) {
        await sleep(3500); // an external receiver attaches to Local A
        void say('STUDIOTEST MARK program-red');
        // mode switch while on air: the picture must not change
        await req('studio.set', { enabled: false });
        await sleep(600);
        st = await studio();
        add('live: studio off keeps Program', !st.enabled && st.programSceneId === sr);
        await req('studio.set', { enabled: true });
        st = await studio();
        add('live: studio on again, Preview restored', st.enabled && st.previewSceneId === sb && st.programSceneId === sr, JSON.stringify(st));
        await sleep(1500);
        void say('STUDIOTEST MARK preview-edit (yellow visible in Preview only)');
        await sleep(2500);
        const t0 = Date.now();
        await req('studio.transition');
        void say('STUDIOTEST MARK transition');
        const tr = await waitFor(async () => !(await state()).scenes?.transitioning, 40, 100);
        st = await studio();
        add('live: transition ended, Program = old Preview', tr && st.programSceneId === sb, `${Date.now() - t0} ms ${JSON.stringify(st)}`);
        await waitFor(async () => (await studio()).previewSceneId === sr, 30, 100);
        st = await studio();
        add('live: swap — Preview is the old Program scene', st.previewSceneId === sr && !st.live, JSON.stringify(st));
        await sleep(1500);
        // Preview-only edit of the (swapped) Preview scene while the new Program is on air
        await mk(sr, 'ST-magenta', MAGENTA, 300, 300, 1300, 600);
        void say('STUDIOTEST MARK preview-edit-2 (magenta in Preview only)');
        await sleep(3000);
        const o = await req<OutputsData>('output.list');
        const started = o.outputs.filter((x) => x.id === a.id || x.id === b?.id);
        const drops = started.map((x) => x.droppedFrames ?? 0);
        add('live: outputs and recording kept running, no drops', started.length === (b ? 2 : 1) && started.every((x) => x.state === 'Streaming') && o.recording?.state === 'Streaming' && drops.every((d) => d === 0), `drops ${drops.join(',')} REC ${o.recording?.frames} frames`);
        void say('STUDIOTEST MARK end');
      }
      await req('output.stopAll');
      await req('recording.stop');
      add('live: stopped', await waitFor(async () => {
        const o = await req<OutputsData>('output.list');
        return o.outputs.every((x) => x.state === 'Idle') && o.recording?.state === 'Idle';
      }, 160));

      // ---- non-swap + normal mode
      await req('studio.set', { swap: false });
      await req('studio.setPreview', { sceneId: sr });
      await req('studio.transition');
      await waitFor(async () => !(await state()).scenes?.transitioning, 40, 100);
      await sleep(600);
      st = await studio();
      add('swap off: Preview stays after the transition (flagged live)', st.programSceneId === sr && st.previewSceneId === sr && st.live, JSON.stringify(st));
      await req('studio.setPreview', { sceneId: sb });
      await req('studio.set', { enabled: false });
      st = await studio();
      add('studio off: Preview cleared, edit scene = Program', !st.enabled && st.previewSceneId === '' && (await state()).sources?.sceneId === sr, JSON.stringify(st));
      await req('scene.select', { sceneId: sb });
      await waitFor(async () => !(await state()).scenes?.transitioning, 40, 100);
      add('normal mode: scene.select changes Program again', (await state()).scenes?.currentSceneId === sb);
      await req('scene.select', { sceneId: sr });
      await waitFor(async () => !(await state()).scenes?.transitioning, 40, 100);

      // ---- final state for the restart check: studio on, Preview ST-BLUE, swap off
      await req('studio.set', { enabled: true });
      await req('studio.setPreview', { sceneId: sb });
      void say(`STUDIOTEST EXPECT ${JSON.stringify({ program: 'ST-RED', preview: 'ST-BLUE', swap: false })}`);
      await sleep(1800); // the scene collection is saved on the next 1 s tick
    };

    const scenario2 = async () => {
      const sr = await sceneId('ST-RED');
      const sb = await sceneId('ST-BLUE');
      let st = await studio();
      add('restored: studio mode on, Preview, Program, swap off', st.enabled && st.previewSceneId === sb && st.programSceneId === sr && !st.swap, JSON.stringify(st));
      add('restored: the editor works on the Preview scene', (await state()).sources?.sceneId === sb && (await state()).editor?.sceneId === sb);
      add('restored: the Preview scene has its items', (await items(sb)).some((i) => i.name === 'ST-yellow'));
      // removing the Preview scene: Preview falls back to Program
      await req('scene.remove', { sceneId: sb });
      st = await studio();
      add('removing the Preview scene: Preview falls back to Program', st.enabled && st.previewSceneId === sr && st.live, JSON.stringify(st));
      add('edit scene follows', (await state()).sources?.sceneId === sr);
      await req('studio.set', { enabled: false });
      st = await studio();
      add('studio off again', !st.enabled && st.previewSceneId === '');
      // leave studio mode ON for the shutdown (clean exit with the Preview reference held)
      await req('studio.set', { enabled: true });
      st = await studio();
      add('studio on for shutdown', st.enabled && st.previewSceneId !== sr, JSON.stringify(st));
      await sleep(1800);
    };

    // 3 / 4: shutdown check only (diagnostics for the memory counter): studio mode on / not touched.
    const scenarioQuit = async () => {
      if (mode === 3) await req('studio.set', { enabled: true });
      await sleep(1500);
    };
    void (mode >= 3 ? scenarioQuit() : mode === 2 ? scenario2() : scenario1())
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(() => {
        offScene();
        const failed = log.filter((s) => !s.ok).length;
        void say(`STUDIOTEST RESULT mode=${mode} passed=${log.length - failed}/${log.length}`).then(() => {
          setDone(true);
          if (new URLSearchParams(window.location.search).get('autoQuit') === '1') void bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
        });
      });
  }, [bridge, mode]);

  const failed = steps.filter((s) => !s.ok).length;
  return (
    <div className="scene-test small mono" ref={ref} data-testid="studio-test">
      <strong>
        studioTest {mode}: {done ? `done, ${steps.length - failed}/${steps.length} passed` : 'running…'}
      </strong>
      {steps.slice(-12).map((s, i) => (
        <div key={i} className={s.ok ? '' : 'output__error'}>
          {s.ok ? 'PASS' : 'FAIL'} {s.name}
        </div>
      ))}
    </div>
  );
}
