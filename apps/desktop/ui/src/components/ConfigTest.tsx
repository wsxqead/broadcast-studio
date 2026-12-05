import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { BridgeError } from '../protocol/bridge';
import type { ConfigSnapshot, EngineState, OutputsData, ProfileDoc, StreamPresetDoc } from '../protocol/types';

/**
 * Diagnostics only (dev server, ?configTest=1 or 2): runs the Phase 5.1
 * settings scenario through the real host and lists pass/fail per step.
 * 1: presets CRUD, keys, live-broadcast refusals, profile switch/video change,
 *    export/import. 2: after a restart: restore check + a refused save
 *    (the test script makes the profile file read-only first).
 * Uses only fake keys and the local test servers. Not translated (test tool).
 */
type Step = { name: string; ok: boolean; detail: string };
// React StrictMode (dev) runs effects twice: the scenario must run once per page load.
let started = false;

export function ConfigTest({ mode }: { mode: number }) {
  const { bridge } = useApp();
  const [steps, setSteps] = useState<Step[]>([]);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (started) return;
    started = true;
    const log: Step[] = [];
    // Phase 5.2: steps also go to the host log (diag.log) for unattended runs.
    const say = (text: string) => bridge.request('diag.log', { text: text.slice(0, 1900) }).catch(() => undefined);
    const add = (name: string, ok: boolean, detail = '') => {
      log.push({ name, ok, detail });
      setSteps([...log]);
      void say(`CONFIGTEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail.slice(0, 200)}` : ''}`);
    };
    const req = <T,>(cmd: Parameters<typeof bridge.request>[0], params: Record<string, unknown> = {}) => bridge.request<T>(cmd, params, 30000);
    const refused = async (name: string, cmd: Parameters<typeof bridge.request>[0], params: Record<string, unknown>, reason: string) => {
      try {
        await req(cmd, params);
        add(name, false, 'accepted');
      } catch (e) {
        const m = e instanceof BridgeError ? e.message : String(e);
        add(name, m.startsWith(`${reason}|`), m);
      }
    };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const waitState = async (id: string, want: string) => {
      for (let i = 0; i < 40; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- polling the engine on purpose
        const o = await req<OutputsData>('output.list');
        if (o.outputs.find((x) => x.id === id)?.state === want) return true;
        // eslint-disable-next-line no-await-in-loop
        await sleep(250);
      }
      return false;
    };
    const list = () => req<ConfigSnapshot>('config.list');

    const scenario1 = async () => {
      let c = await list();
      const active = c.activeProfileId;
      const prof = c.items.profile.find((p) => p.id === active) as ProfileDoc;
      add('template: 1 profile, 3 destinations, 3 keys', c.items.profile.length >= 1 && c.items.streamPreset.length >= 3 && c.secrets.length >= 3,
        `profiles ${c.items.profile.length}, presets ${c.items.streamPreset.length}, keys ${c.secrets.length}`);
      const { id } = await req<{ id: string }>('config.create', {
        kind: 'streamPreset', addToProfileId: active,
        data: { name: 'T1', service: { settings: { server: 'rtmp://127.0.0.1:1936/live' } } },
      });
      let o = await req<OutputsData>('output.list');
      add('create + add to active profile -> engine output', o.outputs.some((x) => x.id === id), id);
      await req('config.update', { kind: 'streamPreset', id, data: { video: { bitrateKbps: 4500 } } });
      c = await list();
      add('update bitrate', (c.items.streamPreset.find((x) => x.id === id) as StreamPresetDoc).video.bitrateKbps === 4500);
      await refused('start without key refused', 'output.start', { id }, 'no_key');
      await req('secret.set', { presetId: id, value: 'bs-ms-T1' });
      c = await list();
      add('key stored (presence only in snapshot)', c.secrets.some((s) => s.id === id) && !JSON.stringify(c).includes('bs-ms-T1'));
      await req('config.rename', { kind: 'streamPreset', id, name: 'T1 renamed' });
      const dup = await req<{ id: string }>('config.duplicate', { kind: 'streamPreset', id });
      c = await list();
      add('rename + duplicate (key not copied)', c.items.streamPreset.some((x) => x.name === 'T1 renamed') && !c.secrets.some((s) => s.id === dup.id));
      await refused('delete referenced preset refused', 'config.delete', { kind: 'streamPreset', id }, 'referenced');
      await refused('invalid server refused', 'config.update', { kind: 'streamPreset', id, data: { service: { settings: { server: 'http://x' } } } }, 'invalid');

      await req('output.start', { id });
      add('T1 streams with the stored key', await waitState(id, 'Streaming'));
      await refused('edit live output refused', 'config.update', { kind: 'streamPreset', id, data: { video: { bitrateKbps: 3000 } } }, 'output_on_air');
      await refused('key change on live output refused', 'secret.set', { presetId: id, value: 'x' }, 'output_on_air');
      await refused('profile switch while live refused', 'profile.apply', { id: active }, 'on_air');
      await refused('canvas change while live refused', 'config.update', { kind: 'profile', id: active, data: { video: { baseWidth: 1280, baseHeight: 720 } } }, 'on_air');
      const other = c.items.streamPreset.find((x) => x.name === 'Local C');
      if (other) {
        await req('config.update', { kind: 'streamPreset', id: other.id, data: { video: { bitrateKbps: 2500 } } });
        add('edit an idle output while another is live', true);
        await req('config.update', { kind: 'streamPreset', id: other.id, data: { video: { bitrateKbps: 3000 } } });
      }
      await req('output.stop', { id });
      add('T1 stopped', await waitState(id, 'Idle'));

      await req('config.update', { kind: 'profile', id: active, data: { outputs: prof.outputs } });
      o = await req<OutputsData>('output.list');
      add('removed from profile -> engine output gone', !o.outputs.some((x) => x.id === id));
      await req('config.delete', { kind: 'streamPreset', id });
      await req('config.delete', { kind: 'streamPreset', id: dup.id });
      c = await list();
      add('deleted (and its key)', !c.items.streamPreset.some((x) => x.id === id) && !c.secrets.some((s) => s.id === id));

      const p2 = await req<{ id: string }>('config.create', { kind: 'profile', data: { name: 'P2 720p30', video: { baseWidth: 1280, baseHeight: 720, fps: 30 } } });
      await req('profile.apply', { id: p2.id });
      await sleep(500);
      let st = await req<EngineState>('engine.getState');
      add('apply P2: 1280x720@30, no outputs', st.video?.baseWidth === 1280 && st.video?.fps === 30 && (st.outputs?.outputs.length ?? -1) === 0,
        `${st.video?.baseWidth}x${st.video?.baseHeight}@${st.video?.fps}, outputs ${st.outputs?.outputs.length}`);
      await refused('delete active profile refused', 'config.delete', { kind: 'profile', id: p2.id }, 'active_profile');
      await req('profile.apply', { id: active });
      await sleep(500);
      st = await req<EngineState>('engine.getState');
      add('apply back: 1920x1080@60, 3 outputs', st.video?.baseWidth === 1920 && st.video?.fps === 60 && st.outputs?.outputs.length === 3);
      await req('config.delete', { kind: 'profile', id: p2.id });

      const ex = await req<{ file: string }>('config.export', { profileId: active });
      add('export', !!ex.file, ex.file);
      const im = await req<{ profileId: string }>('config.import', {});
      c = await list();
      const imported = c.items.profile.find((p) => p.id === im.profileId) as ProfileDoc | undefined;
      add('import: new ids, keys not included',
        !!imported && imported.outputs.length === 3 && imported.outputs.every((x) => !c.secrets.some((s) => s.id === x.streamPresetId)),
        imported?.name ?? '');
    };

    const scenario2 = async () => {
      const c = await list();
      const prof = c.items.profile.find((p) => p.id === c.activeProfileId);
      add('restored active profile', !!prof, prof?.name ?? '');
      add('recovered notices', true, JSON.stringify(c.recovered));
      const st = await req<EngineState>('engine.getState');
      add('restored scene', true, st.scenes?.currentSceneId ?? '');
      // Scene changes are saved into the scene collection (next 1 s tick); restored on the next start.
      await req('scene.select', { sceneId: 'solid' });
      await sleep(1600);
      await refused('save to a read-only file refused, nothing lost', 'config.rename', { kind: 'profile', id: c.activeProfileId, name: 'should not be saved' }, 'save_failed');
      const after = await list();
      add('name unchanged in memory', after.items.profile.find((p) => p.id === c.activeProfileId)?.name === prof?.name);
    };

    void (mode === 2 ? scenario2() : scenario1())
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(() => {
        setDone(true);
        const failed = log.filter((x) => !x.ok).length;
        void say(`CONFIGTEST RESULT mode=${mode} passed=${log.length - failed}/${log.length}`).then(() => {
          // ?autoQuit=1: unattended run (tests/harness/desktop/run-scene-test.ps1)
          if (new URLSearchParams(window.location.search).get('autoQuit') === '1') void bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
        });
      });
  }, [bridge, mode]);

  const failed = steps.filter((s) => !s.ok).length;
  return (
    <div className="config-test small mono" data-testid="config-test">
      <strong>
        configTest {mode}: {done ? `done, ${steps.length - failed}/${steps.length} passed` : 'running…'}
      </strong>
      {steps.map((s, i) => (
        <div key={i} className={s.ok ? '' : 'output__error'}>
          {s.ok ? 'PASS' : 'FAIL'} {s.name} {s.detail && `— ${s.detail.slice(0, 90)}`}
        </div>
      ))}
    </div>
  );
}
