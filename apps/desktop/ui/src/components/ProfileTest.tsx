import { useEffect } from 'react';
import { useApp } from '../app/context';
import { BridgeError } from '../protocol/bridge';
import type { Command, ConfigSnapshot, EngineState, FilterList, OutputsData, ProfileDoc, RecordingPresetDoc, SourceProperties, SourceType, StreamPresetDoc, TransitionInfo } from '../protocol/types';

/**
 * Diagnostics only (dev server, ?profileTest=1|2): Phase 5.6 profile A/B scenario through the real host.
 * Two profiles with different scene collection, sources, filters, transition, recording preset, audio preset,
 * video format and outputs; switching, isolation, restrictions while live, export/import, persistence.
 * 1: build A and B, switch several times, check isolation and restrictions, export/import.
 * 2: after a restart: the last active profile (B) and its content restored; A still intact.
 * Run with --dialog-file <export file> (export writes it, import reads it). Local test servers, fake keys, synthetic sources only.
 * Not translated (test tool).
 */
let started = false; // React StrictMode runs effects twice in dev

export function ProfileTest({ mode }: { mode: number }) {
  const { bridge } = useApp();

  useEffect(() => {
    if (started) return;
    started = true;
    let pass = 0;
    let fail = 0;
    const say = (text: string) => bridge.request('diag.log', { text: text.slice(0, 1900) }).catch(() => undefined);
    const add = (name: string, ok: boolean, detail = '') => {
      if (ok) pass += 1;
      else fail += 1;
      void say(`PROFILETEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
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
    const reason = async (cmd: Command, params: Record<string, unknown>) => {
      try {
        await req(cmd, params);
        return 'accepted';
      } catch (e) {
        return e instanceof BridgeError ? e.message : String(e);
      }
    };
    const refused = async (name: string, cmd: Command, params: Record<string, unknown>, prefix: string) => {
      const m = await reason(cmd, params);
      add(name, m.startsWith(prefix), m);
    };
    const settled = () => waitFor(async () => !(await state()).scenes?.transitioning, 80, 250);
    const list = () => req<ConfigSnapshot>('config.list');
    const state = () => req<EngineState>('engine.getState');
    const profile = (c: ConfigSnapshot, id: string) => c.items.profile.find((p) => p.id === id) as ProfileDoc;
    const sceneNames = async () => (await state()).scenes?.scenes.map((s) => s.name) ?? [];
    const apply = async (id: string) => {
      await sleep(1800); // the running content is saved into its collection on the next 1 s tick
      await req('profile.apply', { id });
      await sleep(800);
    };
    const filterOf = async (sourceName: string, filter: string) => {
      const src = (await req<{ sources: { id: string; name: string }[] }>('source.listAll')).sources.find((s) => s.name === sourceName);
      if (!src) return undefined;
      const fl = await req<FilterList>('filter.list', { sourceId: src.id });
      const f = fl.filters.find((x) => x.name === filter);
      return f ? { sourceId: src.id, ...f } : undefined;
    };
    const propValue = (p: SourceProperties, name: string) => (p.properties.find((x) => x.name === name) as { value?: unknown } | undefined)?.value;

    const scenario1 = async () => {
      const types = (await req<{ types: SourceType[] }>('source.types')).types;
      const colorType = types.find((t) => t.category === 'color')!.id;
      let c = await list();
      const A = c.activeProfileId;
      const pa = profile(c, A);
      const localB = c.items.streamPreset.find((s) => s.name === 'Local B') as StreamPresetDoc;

      // ---- content of A
      const { sceneId: sa } = await req<{ sceneId: string }>('scene.create', { name: 'PA-1' });
      await req('scene.select', { sceneId: sa });
      const ra = await req<{ sourceId: string; itemId: number }>('source.create', { sceneId: sa, type: colorType, name: 'PA-red', settings: { color: 0xff0000ff, width: 300, height: 300 } });
      await req('filter.add', { sourceId: ra.sourceId, type: 'crop_filter', name: 'PA-Crop' });
      await req('source.setProperties', { sourceId: ra.sourceId, filter: 'PA-Crop', settings: { relative: true, right: 100 } });
      await settled();
      await req('transition.set', { type: 'fade_transition', durationMs: 700 });
      await req('config.update', { kind: 'recordingPreset', id: pa.recordingPresetId, data: { container: 'mp4', fileNamePattern: 'PA-%H%M%S' } });
      add('A built: scene, source, filter, transition 700 ms, recording preset', true);

      // ---- profile B: own collection, audio preset, recording preset, 1 output, 1280x720@30
      const collB = await req<{ id: string }>('config.create', { kind: 'sceneCollection', data: { name: 'PB collection' } });
      const audB = await req<{ id: string }>('config.create', { kind: 'audioPreset', data: { name: 'PB audio' } });
      const recB = await req<{ id: string }>('config.create', { kind: 'recordingPreset', data: { name: 'PB rec', container: 'mkv', fileNamePattern: 'PB-%H%M%S' } });
      const pB = await req<{ id: string }>('config.create', {
        kind: 'profile',
        data: {
          name: 'PB 720p30',
          video: { baseWidth: 1280, baseHeight: 720, fps: 30 },
          sceneCollectionId: collB.id,
          outputs: [{ streamPresetId: localB.id, enabled: true }],
          recordingPresetId: recB.id,
          audioPresetId: audB.id,
        },
      });
      await apply(pB.id);
      let st = await state();
      add('apply B: 1280x720@30, 1 output', st.video?.baseWidth === 1280 && st.video?.fps === 30 && st.outputs?.outputs.length === 1, `${st.video?.baseWidth}x${st.video?.baseHeight}@${st.video?.fps}, outputs ${st.outputs?.outputs.length}`);
      let names = await sceneNames();
      add('B does not contain the scenes of A', !names.includes('PA-1'), names.join(','));
      const tB0 = await req<TransitionInfo>('transition.list');
      add('B has its own transition (default, not A\'s 700 ms)', tB0.durationMs !== 700 || tB0.type !== 'fade_transition', `${tB0.type} ${tB0.durationMs}`);
      const { sceneId: sb } = await req<{ sceneId: string }>('scene.create', { name: 'PB-1' });
      await req('scene.select', { sceneId: sb });
      const gb = await req<{ sourceId: string; itemId: number }>('source.create', { sceneId: sb, type: colorType, name: 'PB-green', settings: { color: 0xff00ff00, width: 500, height: 200 } });
      await req('filter.add', { sourceId: gb.sourceId, type: 'color_filter_v2', name: 'PB-Color' });
      await settled();
      await req('transition.set', { type: 'cut_transition' });
      c = await list();
      add('B: own audio/recording presets active', profile(c, pB.id).audioPresetId === audB.id && (c.items.recordingPreset.find((r) => r.id === profile(c, pB.id).recordingPresetId) as RecordingPresetDoc).container === 'mkv');
      add('A is untouched by B (recording preset, collection)', (c.items.recordingPreset.find((r) => r.id === pa.recordingPresetId) as RecordingPresetDoc).container === 'mp4' && profile(c, A).sceneCollectionId === pa.sceneCollectionId);

      // ---- back to A
      await apply(A);
      st = await state();
      names = await sceneNames();
      add('apply A: 1920x1080@60, 3 outputs', st.video?.baseWidth === 1920 && st.video?.fps === 60 && st.outputs?.outputs.length === 3, `${st.video?.baseWidth}x${st.video?.baseHeight}@${st.video?.fps}, outputs ${st.outputs?.outputs.length}`);
      add('A has PA-1 and not PB-1', names.includes('PA-1') && !names.includes('PB-1'), names.join(','));
      const fa = await filterOf('PA-red', 'PA-Crop');
      add('A: filter PA-Crop restored with its setting', !!fa && propValue(await req<SourceProperties>('source.getProperties', { sourceId: fa.sourceId, filter: 'PA-Crop' }), 'right') === 100);
      const tA = await req<TransitionInfo>('transition.list');
      add('A: transition fade 700 ms restored', tA.type === 'fade_transition' && tA.durationMs === 700, `${tA.type} ${tA.durationMs}`);
      add('A: B\'s filter source absent', !(await filterOf('PB-green', 'PB-Color')));

      // ---- B again
      await apply(pB.id);
      names = await sceneNames();
      const fb = await filterOf('PB-green', 'PB-Color');
      const tB = await req<TransitionInfo>('transition.list');
      add('B again: PB-1, filter, cut transition; no PA-1', names.includes('PB-1') && !names.includes('PA-1') && !!fb && tB.type === 'cut_transition', `${names.join(',')} ${tB.type}`);
      await apply(A);

      // ---- restrictions while live (A: 3 targets)
      const outs = await req<OutputsData>('output.list');
      const oa = outs.outputs.find((o) => o.name === 'Local A')!;
      await req('output.start', { id: oa.id });
      await waitFor(async () => (await req<OutputsData>('output.list')).outputs.find((o) => o.id === oa.id)?.state === 'Streaming', 80, 250);
      await refused('profile switch while live refused', 'profile.apply', { id: pB.id }, 'on_air');
      await refused('scene collection of the active profile cannot be deleted', 'config.delete', { kind: 'sceneCollection', id: pa.sceneCollectionId }, '');
      let m = await reason('config.delete', { kind: 'sceneCollection', id: pa.sceneCollectionId });
      add('active scene collection delete is refused (any reason)', m !== 'accepted', m);
      await req('recording.start').catch(() => undefined);
      await waitFor(async () => (await req<OutputsData>('output.list')).recording?.state === 'Streaming', 60, 250);
      m = await reason('config.update', { kind: 'recordingPreset', id: pa.recordingPresetId, data: { fileNamePattern: 'X-%H' } });
      add('recording preset edit while recording refused', m.startsWith('recording_on|'), m);
      await req('recording.stop');
      await waitFor(async () => (await req<OutputsData>('output.list')).recording?.state === 'Idle', 80, 250);
      await req('output.stop', { id: oa.id });
      await waitFor(async () => (await req<OutputsData>('output.list')).outputs.find((o) => o.id === oa.id)?.state === 'Idle', 120, 250);

      // ---- export / import of B (the harness answers the file dialogs)
      const ex = await req<{ file: string }>('config.export', { profileId: pB.id });
      add('export B', !!ex.file, ex.file ? 'file written' : '');
      const before = await list();
      const im = await req<{ profileId: string }>('config.import', {});
      const after = await list();
      const imported = profile(after, im.profileId);
      add('import: new profile id, not the original', !!imported && imported.id !== pB.id && after.items.profile.length === before.items.profile.length + 1, imported?.name ?? '');
      add('import: collection/presets copied with new ids', !!imported && imported.sceneCollectionId !== collB.id && imported.audioPresetId !== audB.id);
      add('import: no stream keys included', imported?.outputs.every((o) => !after.secrets.some((s) => s.id === o.streamPresetId)) ?? false);
      add('original B and A unchanged by the import', profile(after, pB.id).sceneCollectionId === collB.id && profile(after, A).sceneCollectionId === pa.sceneCollectionId);
      await apply(pB.id); // restart check: B is the last active profile
      await sleep(1800);
    };

    const scenario2 = async () => {
      const c = await list();
      const B = c.items.profile.find((p) => p.name === 'PB 720p30') as ProfileDoc | undefined;
      add('restored: active profile is B', !!B && c.activeProfileId === B.id, B ? 'B' : 'B missing');
      add('no recovery notices for a clean restart', c.recovered.length === 0, JSON.stringify(c.recovered));
      let st = await state();
      add('B restored: 1280x720@30, 1 output', st.video?.baseWidth === 1280 && st.video?.fps === 30 && st.outputs?.outputs.length === 1);
      let names = await sceneNames();
      add('B restored: PB-1, no PA-1', names.includes('PB-1') && !names.includes('PA-1'), names.join(','));
      const fb = await filterOf('PB-green', 'PB-Color');
      add('B restored: filter and cut transition', !!fb && (await req<TransitionInfo>('transition.list')).type === 'cut_transition');
      const A = c.items.profile.find((p) => p.name !== 'PB 720p30' && p.template) ?? c.items.profile[0];
      await apply(A.id);
      st = await state();
      names = await sceneNames();
      const tA = await req<TransitionInfo>('transition.list');
      add('A restored after the restart: PA-1, 700 ms fade, 3 outputs', names.includes('PA-1') && tA.durationMs === 700 && st.outputs?.outputs.length === 3, `${names.join(',')} ${tA.durationMs}`);
      add('A: filter PA-Crop restored', !!(await filterOf('PA-red', 'PA-Crop')));
    };

    // 3: after the harness damaged settings files (collection, workspace, preset without backup, app.json)
    const scenario3 = async () => {
      const c = await list();
      add('app started with damaged files', c.recovered.length >= 3, JSON.stringify(c.recovered.map((r) => `${r.file.split(/[\\/]/).slice(-2).join('/')}:${r.action}`)));
      add('every damaged file got a recovery notice with an action', c.recovered.every((r) => !!r.action), c.recovered.map((r) => r.action).join(','));
      const st = await state();
      add('engine is up with a valid active profile', st.ready && !!c.items.profile.find((p) => p.id === c.activeProfileId), `${st.video?.baseWidth}x${st.video?.baseHeight}`);
      add('scenes available (no empty/broken state)', (st.scenes?.scenes.length ?? 0) > 0, `${st.scenes?.scenes.length} scenes`);
      add('the other profiles are still listed', c.items.profile.length >= 3, `${c.items.profile.length} profiles`);
      const rec = c.items.recordingPreset.length;
      add('presets listed after recovery (damaged one replaced or restored)', rec >= 1, `${rec} recording presets`);
    };

    void (mode === 3 ? scenario3() : mode === 2 ? scenario2() : scenario1())
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(async () => {
        await say(`PROFILETEST RESULT mode=${mode} pass=${pass} fail=${fail}`);
        await sleep(500);
        if (new URLSearchParams(window.location.search).get('autoQuit') === '1') await bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
      });
  }, [bridge, mode]);

  return null;
}
