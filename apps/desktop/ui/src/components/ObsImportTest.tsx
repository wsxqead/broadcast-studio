import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { useOcclusion } from '../app/occlusion';
import { BridgeError } from '../protocol/bridge';
import type { Command, ConfigSnapshot, EngineState, ObsImportResult, ObsScan, OutputsData } from '../protocol/types';

/**
 * Diagnostics only (dev server, ?obsImportTest=1|2&obsDir=<synthetic OBS folder>): Phase 6.2 OBS settings
 * import through the real host. The folder is a SYNTHETIC one made by tests/harness/desktop/run-obs-import-test.py
 * (never a real OBS installation: the host is started with --obs-config-dir). Steps go to the host log
 * ("UI: OBSTEST ..."); with &autoQuit=1 the run ends with app.quit. Not translated (test tool).
 * 1: scan, preview, import (new items only), repeated import, damaged file (nothing saved), apply,
 *    recording + stream from the imported profile (frames are checked afterwards by the runner).
 * 2: after a restart: the imported profile, scenes and transition are restored.
 */
type Step = { name: string; ok: boolean; detail: string };
let started = false; // React StrictMode runs effects twice in dev

export function ObsImportTest({ mode }: { mode: number }) {
  const { bridge } = useApp();
  const [steps, setSteps] = useState<Step[]>([]);
  const [done, setDone] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOcclusion(ref, true);

  useEffect(() => {
    if (started) return;
    started = true;
    const obsDir = new URLSearchParams(window.location.search).get('obsDir') ?? '';
    const log: Step[] = [];
    const say = (text: string) => bridge.request('diag.log', { text: text.slice(0, 1900) }).catch(() => undefined);
    const add = (name: string, ok: boolean, detail = '') => {
      log.push({ name, ok, detail });
      setSteps([...log]);
      void say(`OBSTEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
    };
    const req = <T,>(cmd: Command, params: Record<string, unknown> = {}) => bridge.request<T>(cmd, params, 60000);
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
    const cfg = () => req<ConfigSnapshot>('config.list');
    const counts = async () => {
      const c = await cfg();
      return { profile: c.items.profile.length, collection: c.items.sceneCollection.length, stream: c.items.streamPreset.length, rec: c.items.recordingPreset.length, audio: c.items.audioPreset.length };
    };
    const waitFor = async (pred: () => Promise<boolean>, tries = 40, ms = 250) => {
      for (let i = 0; i < tries; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- polling the engine on purpose
        if (await pred()) return true;
        // eslint-disable-next-line no-await-in-loop
        await sleep(ms);
      }
      return false;
    };
    const has = (r: ObsImportResult, status: string, note: string) => r.entries.some((e) => e.status === status && e.note.startsWith(note));

    const scenario1 = async () => {
      // ---- discovery (the default place is overridden by --obs-config-dir; the real OBS folder is never read)
      const auto = await req<ObsScan>('obs.scan');
      add('auto discovery lists profiles and collections', !auto.error && auto.profiles.length === 2 && auto.collections.length === 4, JSON.stringify(auto.profiles.map((p) => p.name)) + JSON.stringify(auto.collections.map((p) => p.name)));
      const direct = await req<ObsScan>('obs.scan', { path: obsDir });
      add('chosen folder lists the same', direct.profiles.length === 2 && direct.collections.length === 4);
      const missing = await req<ObsScan>('obs.scan', { path: `${obsDir}/nowhere` });
      add('a missing folder is reported, not an error', missing.error.startsWith('not_found|'), missing.error);
      const notObs = await req<ObsScan>('obs.scan', { path: `${obsDir}/basic/profiles` });
      add('a folder that is not an OBS settings folder is reported', notObs.error.startsWith('not_obs_folder|') && notObs.profiles.length === 0, notObs.error);
      const profile = direct.profiles.find((p) => p.name === 'Test Profile')?.key ?? '';
      const show = direct.collections.find((p) => p.name === 'Show')?.key ?? '';
      const full = direct.collections.find((p) => p.name === 'Full')?.key ?? '';
      const capture = direct.collections.find((p) => p.name === 'Capture')?.key ?? '';
      const damaged = direct.collections.find((p) => p.key.startsWith('Damaged'))?.key ?? '';
      add('keys found', !!profile && !!show && !!full && !!capture && !!damaged, `${profile} ${show} ${full} ${capture} ${damaged}`);
      await refused('a key that is not in the folder is refused (no path from the UI is opened)', 'obs.preview', { path: obsDir, collection: '../../outside.json' }, 'not_found');
      await refused('nothing selected is refused', 'obs.preview', { path: obsDir }, 'obs_nothing_selected');

      // ---- preview (nothing is saved)
      const before = await counts();
      const pv = await req<ObsImportResult>('obs.preview', { path: obsDir, profile, collection: show });
      add('preview converts scenes and sources', pv.summary.scenes === 2 && pv.summary.sources === 6 && pv.summary.profile && pv.summary.collection, JSON.stringify(pv.summary));
      add('preview: unsupported plugin source', has(pv, 'unsupported', 'type_unsupported|ndi_source'));
      add('preview: missing media files', pv.entries.filter((e) => e.note.startsWith('file_missing|')).length === 2);
      add('preview: unsupported filter', has(pv, 'unsupported', 'filter_unsupported|nvidia_audiofx_filter'));
      add('preview: token parameter removed from the browser URL', has(pv, 'partial', 'url_secret_removed'));
      add('preview: the OBS group is kept as a group', pv.entries.some((e) => e.area === 'scene' && e.item === 'Grp' && e.status === 'ok'));
      add('preview: HEVC stream encoder falls back, reported', pv.entries.some((e) => e.area === 'encoder' && e.status === 'partial'));
      add('preview: server address kept, key not imported', has(pv, 'manual', 'key_not_imported'));
      add('preview: recording folder is information only', has(pv, 'manual', 'recording_folder|'));
      add('preview: scripts reported, not run', has(pv, 'unsupported', 'scripts_not_run'));
      const after = await counts();
      add('preview saved nothing', JSON.stringify(before) === JSON.stringify(after));
      const cap = await req<ObsImportResult>('obs.preview', { path: obsDir, collection: capture });
      add('capture sources are reported as partial (device/target differs)', has(cap, 'partial', 'capture_target_differs') && has(cap, 'partial', 'device_unverified'));
      const dm = await req<ObsImportResult>('obs.preview', { path: obsDir, collection: damaged });
      add('damaged collection: reason shown, no scenes', dm.collectionError.startsWith('damaged|') && dm.summary.scenes === 0, dm.collectionError);

      // ---- import: new items only
      const names0 = (await cfg()).items;
      const imp = await req<ObsImportResult>('obs.import', { path: obsDir, profile, collection: show });
      const c1 = await counts();
      add('import created a profile, collection and 3 presets', !!imp.profileId && !!imp.collectionId && c1.profile === before.profile + 1 && c1.collection === before.collection + 1 && c1.stream === before.stream + 1 && c1.rec === before.rec + 1 && c1.audio === before.audio + 1, JSON.stringify(c1));
      const snap = await cfg();
      add('existing items kept their names', names0.profile.every((p) => snap.items.profile.some((q) => q.id === p.id && q.name === p.name)) && names0.sceneCollection.every((p) => snap.items.sceneCollection.some((q) => q.id === p.id && q.name === p.name)));
      add('active profile did not change (apply is a separate step)', snap.activeProfileId === (await cfg()).activeProfileId && snap.activeProfileId !== imp.profileId);
      add('new names', snap.items.profile.some((p) => p.name === 'OBS: Test Profile') && snap.items.sceneCollection.some((p) => p.name === 'Show'), snap.items.profile.map((p) => p.name).join(','));
      const imp2 = await req<ObsImportResult>('obs.import', { path: obsDir, profile, collection: show });
      const c2 = await counts();
      const s2 = await cfg();
      add('same import again: new items with distinct names', c2.profile === c1.profile + 1 && c2.collection === c1.collection + 1 && imp2.profileId !== imp.profileId && new Set(s2.items.profile.map((p) => p.name)).size === s2.items.profile.length, s2.items.profile.map((p) => p.name).join(','));
      await refused('damaged collection alone cannot be imported', 'obs.import', { path: obsDir, collection: damaged }, 'obs_import_failed');
      const c3 = await counts();
      add('failed import left nothing behind', JSON.stringify(c3) === JSON.stringify(c2), JSON.stringify(c3));
      const imp3 = await req<ObsImportResult>('obs.import', { path: obsDir, profile: direct.profiles.find((p) => p.name === 'Simple Profile')?.key ?? '', collection: full });
      add('Simple-mode profile + collection with global audio imported (not applied)', !!imp3.profileId && imp3.entries.some((e) => e.area === 'audio' && e.note === 'global_audio'), imp3.profileName);
      add('collection-only import keeps profiles untouched', await req<ObsImportResult>('obs.import', { path: obsDir, collection: capture }).then(async (r) => !!r.collectionId && !r.profileId && (await counts()).profile === c3.profile + 1));

      // ---- apply the first imported profile, then record and stream from it
      await req('profile.apply', { id: imp.profileId });
      const st = await state();
      const names = st.scenes?.scenes.map((s) => s.name) ?? [];
      add('applied: scenes of the OBS collection', ['Main', 'Lower'].every((n) => names.includes(n)) && !names.includes('Grp') && st.scenes?.scenes[0]?.name === 'Main', names.join(','));
      add('applied: current scene and canvas', st.scenes?.scenes.find((s) => s.id === st.scenes?.currentSceneId)?.name === 'Main' && st.video?.baseWidth === 1920 && Math.round(st.video?.fps ?? 0) === 30, JSON.stringify(st.video));
      add('applied: transition fade 400 ms', st.transition?.type === 'fade_transition' && st.transition?.durationMs === 400);
      const main = st.scenes?.scenes.find((s) => s.name === 'Main')?.id ?? '';
      const items = (await req<{ items: { name: string; visible: boolean; locked: boolean; isScene: boolean; isGroup?: boolean; children?: unknown[] }[] }>('source.list', { sceneId: main })).items;
      add('applied: 7 scene items (the plugin item is left out), nested scene and group kept', items.length === 7 && items.some((i) => i.name === 'Lower' && i.isScene) && items.some((i) => i.name === 'Grp' && i.isGroup && (i.children?.length ?? 0) > 0), items.map((i) => i.name).join(','));
      add('applied: hidden and locked flags', items.some((i) => i.name === 'Lower' && i.visible === false) && items.some((i) => i.name === 'bg' && i.locked));
      const outs = await req<OutputsData>('output.list');
      const o = outs.outputs.find((x) => x.name === 'OBS: Test Profile');
      add('applied: stream destination from the profile (blocked until a key is set)', !!o, JSON.stringify(outs.outputs.map((x) => x.name)));
      const cfgNow = await cfg();
      const preset = cfgNow.items.streamPreset.find((p) => p.name === 'OBS: Test Profile');
      add('no stream key stored by the import', !!preset && !cfgNow.secrets.some((s) => s.id === preset.id));
      if (preset && o) {
        await req('secret.set', { presetId: preset.id, value: 'bs-ms-A' }); // fake key of the local test server
        await req('scene.select', { sceneId: main });
        await req('output.start', { id: preset.id });
        await req('recording.start');
        const live = await waitFor(async () => {
          const l = await req<OutputsData>('output.list');
          return l.outputs.find((x) => x.id === preset.id)?.state === 'Streaming' && l.recording?.state === 'Streaming';
        }, 80);
        add('imported profile: stream + recording started', live);
        void say(`OBSTEST LIVE recording=${(await req<OutputsData>('output.list')).recording?.path ?? ''}`);
        await sleep(4500);
        const l = await req<OutputsData>('output.list');
        add('imported profile: no dropped frames', (l.outputs.find((x) => x.id === preset.id)?.droppedFrames ?? 1) === 0);
        await req('output.stopAll');
        await req('recording.stop');
        add('stopped', await waitFor(async () => {
          const x = await req<OutputsData>('output.list');
          return x.outputs.every((y) => y.state === 'Idle') && x.recording?.state === 'Idle';
        }, 160));
      }
      void say(`OBSTEST EXPECT ${JSON.stringify({ profile: 'OBS: Test Profile', scenes: names })}`);
      await sleep(1800);
    };

    const scenario2 = async () => {
      const c = await cfg();
      const active = c.items.profile.find((p) => p.id === c.activeProfileId);
      add('restored: the imported profile is active', active?.name === 'OBS: Test Profile', active?.name);
      const st = await state();
      const names = st.scenes?.scenes.map((s) => s.name) ?? [];
      add('restored: scenes', ['Main', 'Lower'].every((n) => names.includes(n)), names.join(','));
      add('restored: transition', st.transition?.type === 'fade_transition' && st.transition?.durationMs === 400);
      const main = st.scenes?.scenes.find((s) => s.name === 'Main')?.id ?? '';
      add('restored: scene items', ((await req<{ items: unknown[] }>('source.list', { sceneId: main })).items.length) === 7);
    };

    void (mode === 2 ? scenario2() : scenario1())
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(() => {
        const failed = log.filter((s) => !s.ok).length;
        void say(`OBSTEST RESULT mode=${mode} passed=${log.length - failed}/${log.length}`).then(() => {
          setDone(true);
          if (new URLSearchParams(window.location.search).get('autoQuit') === '1') void bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
        });
      });
  }, [bridge, mode]);

  const failed = steps.filter((s) => !s.ok).length;
  return (
    <div className="scene-test small mono" ref={ref} data-testid="obs-import-test">
      <strong>
        obsImportTest {mode}: {done ? `done, ${steps.length - failed}/${steps.length} passed` : 'running…'}
      </strong>
      {steps.slice(-12).map((s, i) => (
        <div key={i} className={s.ok ? '' : 'output__error'}>
          {s.ok ? 'PASS' : 'FAIL'} {s.name}
        </div>
      ))}
    </div>
  );
}
