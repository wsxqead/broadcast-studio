import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { useOcclusion } from '../app/occlusion';
import { BridgeError } from '../protocol/bridge';
import type {
  AudioData,
  Command,
  EngineState,
  OutputsData,
  SceneItem,
  SourceProperties,
  SourceProperty,
  SourceSummary,
  SourceType,
  SourcesData,
} from '../protocol/types';

/**
 * Diagnostics only (dev server, ?sceneTest=1 or 2): Phase 5.2 scene/source
 * scenario through the real host. Every step is written to the host log
 * ("UI: SCENETEST ...", diag.log) and listed here; with &autoQuit=1 the run
 * ends with app.quit (tests/harness/desktop/run-scene-test.ps1).
 * 1: CRUD, sources of every verifiable type, properties, references and
 *    cycles, changes while streaming + recording, browser source create/delete loop.
 * 2: after a restart: restored scenes/sources/properties, last-scene protection.
 * Uses only local files from the run folder's assets and the local test servers.
 * Display capture and video capture devices are not created (they would show the
 * real screen / open a camera). Not translated (test tool).
 */
type Step = { name: string; ok: boolean; detail: string };
let started = false; // React StrictMode runs effects twice in dev

function findProp(props: SourceProperty[], name: string): SourceProperty | undefined {
  for (const p of props) {
    if (p.name === name) return p;
    if (p.type === 'group') {
      const c = findProp(p.children, name);
      if (c) return c;
    }
  }
  return undefined;
}

export function SceneTest({ mode }: { mode: number }) {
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
      void say(`SCENETEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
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
    const items = async (sceneId: string) => (await req<SourcesData>('source.list', { sceneId })).items;
    const all = async () => (await req<{ sources: SourceSummary[] }>('source.listAll')).sources;
    const props = (sourceId: string) => req<SourceProperties>('source.getProperties', { sourceId });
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
    let sceneEvents = 0;
    const offScene = bridge.on('scene.changed', () => {
      sceneEvents += 1;
    });
    const peaks: Record<string, number> = {};
    const offLevel = bridge.on('audio.level', (d) => {
      for (const l of (d as { levels: { id: string; peakL: number }[] }).levels) peaks[l.id] = Math.max(peaks[l.id] ?? -96, l.peakL);
    });

    const scenario1 = async () => {
      // ---- environment: asset paths from the test template's sources (read back from libobs)
      const imgPath = String((findProp((await props('pattern-image')).properties, 'file') as { value: string }).value);
      const tonePath = String((findProp((await props('tone')).properties, 'local_file') as { value: string }).value);
      const htmlPath = String((findProp((await props('browser')).properties, 'local_file') as { value: string }).value);
      add('template asset paths read back', !!imgPath && !!tonePath && !!htmlPath, `${imgPath.split('/').pop()}, ${tonePath.split('/').pop()}, ${htmlPath.split('/').pop()}`);

      const types = (await req<{ types: SourceType[] }>('source.types')).types;
      const avail = (c: string) => types.find((x) => x.category === c);
      const want = ['display', 'window', 'game', 'camera', 'image', 'media', 'text', 'color', 'browser', 'scene'];
      add('source types: 10 offered categories available', want.every((c) => avail(c)?.available), types.map((x) => `${x.category}=${x.id || '-'}${x.deferred ? '(5.4)' : ''}`).join(' '));
      // Phase 5.4: audio device types are offered; a device source needs its device in the creation settings.
      add('audio device types offered (not deferred since 5.4)', types.filter((x) => x.category.startsWith('audio')).every((x) => !x.deferred));
      await refused('audio input without a device refused', 'source.create', { sceneId: 'pattern', type: avail('audioInput')?.id || 'wasapi_input_capture', name: 'x' }, 'invalid');
      await refused('unknown type refused', 'source.create', { sceneId: 'pattern', type: 'vlc_source', name: 'x' }, 'unsupported_type');

      // ---- scenes
      const before = (await state()).scenes?.scenes.length ?? 0;
      const { sceneId: sa } = await req<{ sceneId: string }>('scene.create', { name: 'S-A' });
      add('scene.create', ((await state()).scenes?.scenes.length ?? 0) === before + 1, sa);
      await req('scene.rename', { sceneId: sa, name: 'S-A2' });
      add('scene.rename read back', (await sceneId('S-A2')) === sa);
      await refused('rename to a taken name refused', 'scene.rename', { sceneId: sa, name: '테스트 패턴' }, 'name_taken');
      await refused('empty/long name refused', 'scene.rename', { sceneId: sa, name: 'x'.repeat(65) }, 'invalid');
      await req('scene.select', { sceneId: sa });
      add('scene.select', await waitFor(async () => (await state()).scenes?.currentSceneId === sa));
      await req('scene.move', { sceneId: sa, index: 0 });
      add('scene.move to top', (await state()).scenes?.scenes[0]?.id === sa);
      add('scene.changed events received', sceneEvents >= 3, String(sceneEvents));

      // ---- sources of each verifiable type (non-sensitive local content)
      const created: Record<string, { sourceId: string; itemId: number }> = {};
      const create = async (key: string, type: string, name: string, settings?: Record<string, unknown>) => {
        try {
          created[key] = await req<{ sourceId: string; itemId: number }>('source.create', { sceneId: sa, type, name, ...(settings ? { settings } : {}) });
          return true;
        } catch (e) {
          add(`create ${key}`, false, e instanceof Error ? e.message : String(e));
          return false;
        }
      };
      const size = async (key: string) => (await items(sa)).find((i) => i.itemId === created[key]?.itemId);
      if (await create('color', avail('color')!.id, '시험 색상', { color: 0xff2040a0, width: 1920, height: 1080 }))
        add('color source: video 1920x1080', (await size('color'))?.width === 1920);
      if (await create('image', avail('image')!.id, '시험 이미지', { file: imgPath }))
        add('image source: video size > 0', await waitFor(async () => ((await size('image'))?.width ?? 0) > 0), `${(await size('image'))?.width}x${(await size('image'))?.height}`);
      if (await create('text', avail('text')!.id, '시험 텍스트', { text: '장면 시험 ABC' }))
        add('text source: video size > 0', await waitFor(async () => ((await size('text'))?.width ?? 0) > 0), `${(await size('text'))?.width}x${(await size('text'))?.height}`);
      if (await create('media', avail('media')!.id, '시험 미디어', { is_local_file: true, local_file: tonePath, looping: true })) {
        const id = created.media.sourceId;
        add('media source: mixer channel added', await waitFor(async () => (await req<AudioData>('audio.list')).channels.some((c) => c.id === id)));
        add('media source: audio level > -60 dB', await waitFor(async () => (peaks[id] ?? -96) > -60), `peak ${(peaks[id] ?? -96).toFixed(1)} dB`);
      }
      if (await create('browser', avail('browser')!.id, '시험 브라우저', { is_local_file: true, local_file: htmlPath, width: 640, height: 360, fps_custom: true, fps: 30, css: 'body { background: #204060; }' }))
        add('browser source: video 640x360', await waitFor(async () => (await size('browser'))?.width === 640), `${(await size('browser'))?.width}x${(await size('browser'))?.height}`);
      // Capture sources that capture nothing: window capture with no window, game capture in "specific window" mode with none.
      if (await create('window', avail('window')!.id, '시험 윈도우 캡처')) {
        const p = await props(created.window.sourceId);
        add('window capture: properties (window list) described', !!findProp(p.properties, 'window'), `${p.properties.length} properties`);
      }
      if (await create('game', avail('game')!.id, '시험 게임 캡처', { capture_mode: 'window' })) {
        const p = await props(created.game.sourceId);
        const m = findProp(p.properties, 'capture_mode') as { value: string } | undefined;
        add('game capture: created with "window" mode before it was shown', m?.value === 'window', m?.value ?? '-');
        await refused('list value not in list refused', 'source.setProperties', { sourceId: created.game.sourceId, settings: { capture_mode: 'bogus' } }, 'not_in_list');
      }
      // nested scene + cycles
      const solid = 'solid';
      const { itemId: nestedItem } = await req<{ itemId: number }>('source.addExisting', { sceneId: sa, sourceId: solid });
      add('scene source added (nested scene)', (await items(sa)).some((i) => i.itemId === nestedItem && i.isScene));
      await refused('cycle refused (scene into a scene it contains)', 'source.addExisting', { sceneId: solid, sourceId: sa }, 'cycle');
      await refused('cycle refused (scene into itself)', 'source.addExisting', { sceneId: sa, sourceId: sa }, 'cycle');
      await refused('independent copy of a scene source refused', 'source.duplicate', { sceneId: sa, itemId: nestedItem, independent: true }, 'not_duplicable');
      await refused('scene used inside another scene cannot be deleted', 'scene.remove', { sceneId: solid }, 'scene_in_use');

      // ---- properties: change, read back, validation
      const cs = created.color?.sourceId;
      if (cs) {
        const r = await req<SourceProperties>('source.setProperties', { sourceId: cs, settings: { color: 0xff00a040, width: 640 } });
        // libobs applies video source updates on the next frame: wait for the size.
        add('properties change read back (color, width)', (findProp(r.properties, 'color') as { value: number }).value === 0xff00a040 && (await waitFor(async () => (await size('color'))?.width === 640)));
        await refused('int out of range refused', 'source.setProperties', { sourceId: cs, settings: { width: 99999 } }, 'out_of_range');
        await refused('unknown property refused', 'source.setProperties', { sourceId: cs, settings: { nope: 1 } }, 'unknown_property');
        await refused('wrong value type refused', 'source.setProperties', { sourceId: cs, settings: { width: 'wide' } }, 'invalid_value');
        add('nothing applied from a refused batch', (await size('color'))?.width === 640);
      }
      const ts = created.text?.sourceId;
      if (ts) {
        const w0 = (await size('text'))?.width ?? 0;
        const r = await req<SourceProperties>('source.setProperties', { sourceId: ts, settings: { text: '장면 시험 ABC — 더 긴 문장으로 바꿈', font: { face: 'Malgun Gothic', size: 72, style: 'Bold', flags: 1 } } });
        const f = findProp(r.properties, 'font') as { value: { size: number } } | undefined;
        add('text: text + font change applied (size changed, font 72)', f?.value.size === 72 && (await waitFor(async () => ((await size('text'))?.width ?? w0) !== w0)), `width ${w0} -> ${(await size('text'))?.width}`);
      }
      const bs = created.browser?.sourceId;
      if (bs) {
        const p = await props(bs);
        const names = ['url', 'local_file', 'width', 'height', 'fps', 'css'].filter((n) => findProp(p.properties, n) || n === 'url');
        add('browser: URL/file, width, height, FPS, CSS editable', !!findProp(p.properties, 'local_file') && !!findProp(p.properties, 'css') && !!findProp(p.properties, 'fps'), names.join(','));
        add('browser: url hidden while "local file" is on', !findProp(p.properties, 'url'));
        // Visibility rule in one batch: switch to URL mode and set the URL.
        const r = await req<SourceProperties>('source.setProperties', { sourceId: bs, settings: { is_local_file: false, url: 'about:blank' } });
        add('browser: switching mode shows url in the same batch', (findProp(r.properties, 'url') as { value: string } | undefined)?.value === 'about:blank');
        await req('source.setProperties', { sourceId: bs, settings: { is_local_file: true, local_file: htmlPath, width: 800, css: 'body { background: #402060; }' } });
        add('browser: width 800 applied', await waitFor(async () => (await size('browser'))?.width === 800));
        try {
          await req('source.pressButton', { sourceId: bs, name: 'refreshnocache' });
          add('browser: allow-listed button (refresh) pressed', true);
        } catch (e) {
          add('browser: allow-listed button (refresh) pressed', false, String(e));
        }
        await refused('button not allowed for other sources', 'source.pressButton', { sourceId: cs ?? bs, name: 'refreshnocache' }, 'unknown_property');
      }

      // ---- rename, duplicate (shared / independent), visible, lock, order
      if (cs) {
        await req('source.rename', { sourceId: cs, name: '시험 색상 R' });
        add('source.rename read back', (await items(sa)).find((i) => i.sourceId === cs)?.name === '시험 색상 R');
        await refused('source rename to a scene name refused', 'source.rename', { sourceId: cs, name: 'S-A2' }, 'name_taken');
        const d1 = await req<{ sourceId: string; itemId: number }>('source.duplicate', { sceneId: sa, itemId: created.color.itemId, independent: false });
        const list = await items(sa);
        add('duplicate (shared): same source, uses 2', d1.sourceId === cs && list.filter((i) => i.sourceId === cs).every((i) => i.uses === 2));
        const d2 = await req<{ sourceId: string; itemId: number }>('source.duplicate', { sceneId: sa, itemId: created.color.itemId, independent: true, name: '시험 색상 복사본' });
        const pc = await props(d2.sourceId);
        add('duplicate (independent): new source, settings copied', d2.sourceId !== cs && (findProp(pc.properties, 'color') as { value: number }).value === 0xff00a040);
        await req('source.setProperties', { sourceId: d2.sourceId, settings: { color: 0xffa04000 } });
        add('independent copy changes alone', (findProp((await props(cs)).properties, 'color') as { value: number }).value === 0xff00a040);
        await req('source.setVisible', { sceneId: sa, itemId: d1.itemId, visible: false });
        await req('source.setLocked', { sceneId: sa, itemId: d1.itemId, locked: true });
        const it = (await items(sa)).find((i) => i.itemId === d1.itemId);
        add('visible/locked read back', it?.visible === false && it?.locked === true);
        await req('source.move', { sceneId: sa, itemId: created.color.itemId, index: 0 });
        add('source.move to top', (await items(sa))[0]?.itemId === created.color.itemId);
        const r1 = await req<{ sourceRemoved: boolean }>('source.remove', { sceneId: sa, itemId: d1.itemId });
        add('remove one of two shared items keeps the source', !r1.sourceRemoved && (await all()).some((s) => s.id === cs));
      }

      // Capture sources are not kept (the restart check must not start them again).
      if (created.window) await req('source.remove', { sceneId: sa, itemId: created.window.itemId });
      if (created.game) await req('source.remove', { sceneId: sa, itemId: created.game.itemId });

      // ---- scene duplicate shares sources
      const { sceneId: sb } = await req<{ sceneId: string }>('scene.duplicate', { sceneId: sa, name: 'S-A2 복사본' });
      const [la, lb] = [await items(sa), await items(sb)];
      add('scene.duplicate: same items, shared sources', la.length === lb.length && lb.every((i, k) => i.sourceId === la[k].sourceId && i.uses >= 2), `${lb.length} items`);
      await req('scene.rename', { sceneId: sb, name: 'S-B' });

      // ---- changes while streaming + recording (local test server)
      const outs = await req<OutputsData>('output.list');
      const a = outs.outputs.find((o) => o.name === 'Local A') ?? outs.outputs[0];
      await req('output.start', { id: a.id });
      await req('recording.start');
      const live = await waitFor(async () => {
        const o = await req<OutputsData>('output.list');
        return o.outputs.find((x) => x.id === a.id)?.state === 'Streaming' && o.recording?.state === 'Streaming';
      });
      add('live: Local A streaming + recording', live);
      if (live) {
        await sleep(2000);
        try {
          const { sceneId: sl } = await req<{ sceneId: string }>('scene.create', { name: 'S-LIVE' });
          const c = await req<{ sourceId: string; itemId: number }>('source.create', { sceneId: sa, type: avail('color')!.id, name: '방송 중 추가' });
          await req('source.setProperties', { sourceId: c.sourceId, settings: { color: 0xff40a0a0, width: 320, height: 180 } });
          await req('source.move', { sceneId: sa, itemId: c.itemId, index: 0 });
          await req('source.rename', { sourceId: c.sourceId, name: '방송 중 추가 R' });
          await req('scene.select', { sceneId: sb });
          await sleep(800);
          await req('scene.select', { sceneId: sa });
          await req('source.remove', { sceneId: sa, itemId: c.itemId });
          await req('scene.remove', { sceneId: sl });
          if (bs) await req('source.setProperties', { sourceId: bs, settings: { css: 'body { background: #206040; }' } });
          add('live: scene/source changes accepted', true);
        } catch (e) {
          add('live: scene/source changes accepted', false, e instanceof Error ? e.message : String(e));
        }
        await sleep(3000);
        const o = await req<OutputsData>('output.list');
        const ao = o.outputs.find((x) => x.id === a.id);
        add('live: output and recording kept running, no drops', ao?.state === 'Streaming' && o.recording?.state === 'Streaming' && (ao?.droppedFrames ?? 1) === 0, `A ${ao?.state} dropped ${ao?.droppedFrames}, REC ${o.recording?.state} ${o.recording?.frames} frames`);
        void say(`SCENETEST RECORDING ${o.recording?.path ?? ''}`);
      }
      await req('output.stop', { id: a.id });
      await req('recording.stop');
      add('live: stopped', await waitFor(async () => {
        const o = await req<OutputsData>('output.list');
        return o.outputs.find((x) => x.id === a.id)?.state === 'Idle' && o.recording?.state === 'Idle';
      }, 160));

      // ---- browser source create/delete loop
      let loopOk = true;
      for (let i = 0; i < 20 && loopOk; i += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const b = await req<{ sourceId: string; itemId: number }>('source.create', { sceneId: sa, type: avail('browser')!.id, name: `반복 ${i}`, settings: { is_local_file: true, local_file: htmlPath, width: 320, height: 180 } });
          // eslint-disable-next-line no-await-in-loop
          await sleep(300);
          // eslint-disable-next-line no-await-in-loop
          const r = await req<{ sourceRemoved: boolean }>('source.remove', { sceneId: sa, itemId: b.itemId });
          loopOk = r.sourceRemoved;
        } catch (e) {
          loopOk = false;
          add('browser loop error', false, String(e));
        }
      }
      add('browser source created/removed 20 times', loopOk);

      // ---- final state for the restart check (scenario 2)
      await req('scene.select', { sceneId: sa });
      const finalItems = await items(sa);
      void say(`SCENETEST EXPECT ${JSON.stringify({ scenes: (await state()).scenes?.scenes.map((s) => s.name), items: finalItems.map((i: SceneItem) => [i.name, i.visible, i.locked]) })}`);
      await sleep(1800); // the scene collection is saved on the next 1 s tick
    };

    const scenario2 = async () => {
      const st = await state();
      const names = st.scenes?.scenes.map((s) => s.name) ?? [];
      add('restored scene list and order', names[0] === 'S-A2' && names.includes('S-B') && !names.includes('S-LIVE'), names.join(', '));
      const sa = st.scenes?.scenes.find((s) => s.name === 'S-A2')?.id ?? '';
      add('restored current scene', st.scenes?.currentSceneId === sa);
      const list = await items(sa);
      void say(`SCENETEST RESTORED ${JSON.stringify(list.map((i) => [i.name, i.visible, i.locked]))}`);
      add('restored top item and nested scene', list[0]?.name === '시험 색상 R' && list.some((i) => i.isScene), list.map((i) => i.name).join(', '));
      const color = list.find((i) => i.name === '시험 색상 R');
      if (color) add('restored color property', (findProp((await props(color.sourceId)).properties, 'color') as { value: number }).value === 0xff00a040);
      const br = list.find((i) => i.name === '시험 브라우저');
      if (br) {
        const p = await props(br.sourceId);
        add('restored browser css and width', (findProp(p.properties, 'css') as { value: string }).value.includes('#206040') && (findProp(p.properties, 'width') as { value: number }).value === 800);
        add('restored browser file path (asset: reference resolved)', String((findProp(p.properties, 'local_file') as { value: string }).value).endsWith('browser-qt-test.html'));
      }
      const sb = st.scenes?.scenes.find((s) => s.name === 'S-B')?.id ?? '';
      const lb = await items(sb);
      add('restored shared sources across scenes', lb.length > 0 && lb.every((i) => i.uses >= 2 || i.isScene));
      // last-scene protection: delete scenes down to one
      await req('source.remove', { sceneId: sa, itemId: list.find((i) => i.isScene)?.itemId ?? -1 }).catch(() => undefined);
      const ids = (await state()).scenes?.scenes.map((s) => s.id) ?? [];
      for (const id of ids.slice(1)) {
        // eslint-disable-next-line no-await-in-loop
        await req('scene.remove', { sceneId: id }).catch((e: unknown) => add(`remove ${id}`, false, String(e)));
      }
      const left = (await state()).scenes?.scenes ?? [];
      add('all but one scene removed', left.length === 1, left.map((s) => s.name).join(','));
      await refused('last scene cannot be deleted', 'scene.remove', { sceneId: left[0]?.id ?? '' }, 'last_scene');
      const orphans = (await all()).filter((s) => !s.isScene && s.uses === 0);
      add('no unused sources left after scene deletion', orphans.length === 0, String(orphans.length));
      await sleep(1800);
    };

    void (mode === 2 ? scenario2() : scenario1())
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(() => {
        offScene();
        offLevel();
        const failed = log.filter((s) => !s.ok).length;
        void say(`SCENETEST RESULT mode=${mode} passed=${log.length - failed}/${log.length}`).then(() => {
          setDone(true);
          if (new URLSearchParams(window.location.search).get('autoQuit') === '1') void bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
        });
      });
  }, [bridge, mode]);

  const failed = steps.filter((s) => !s.ok).length;
  return (
    <div className="scene-test small mono" ref={ref} data-testid="scene-test">
      <strong>
        sceneTest {mode}: {done ? `done, ${steps.length - failed}/${steps.length} passed` : 'running…'}
      </strong>
      {steps.slice(-12).map((s, i) => (
        <div key={i} className={s.ok ? '' : 'output__error'}>
          {s.ok ? 'PASS' : 'FAIL'} {s.name}
        </div>
      ))}
    </div>
  );
}
