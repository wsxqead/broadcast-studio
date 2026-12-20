import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { BridgeError } from '../protocol/bridge';
import type { ConfigSnapshot, OutputsData, PlatformInfo, PresetFinding, ProfileDoc, StreamPresetDoc } from '../protocol/types';

/**
 * Diagnostics only (dev server, ?platformTest=1|2): Phase 6 platform adapters
 * through the real host. 1: catalog, adapter/server validation, checks,
 * start/stop of destinations with adapters, fault isolation (server-side
 * receipt: poll-mtx.sh). 2: after a restart.
 * Fake keys and localhost servers only. Not translated (test tool).
 */
type Step = { name: string; ok: boolean; detail: string };
let started = false;

export function PlatformTest({ mode }: { mode: number }) {
  const { bridge, openConfig } = useApp();
  const [steps, setSteps] = useState<Step[]>([]);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (started) return;
    started = true;
    const log: Step[] = [];
    const say = (text: string) => bridge.request('diag.log', { text: text.slice(0, 1900) }).catch(() => undefined);
    const add = (name: string, ok: boolean, detail = '') => {
      log.push({ name, ok, detail });
      setSteps([...log]);
      void say(`PLATFORMTEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail.slice(0, 200)}` : ''}`);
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
    const waitState = async (id: string, want: string[]) => {
      for (let i = 0; i < 60; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- polling the engine on purpose
        const o = await req<OutputsData>('output.list');
        const s = o.outputs.find((x) => x.id === id)?.state ?? '';
        if (want.includes(s)) return s;
        // eslint-disable-next-line no-await-in-loop
        await sleep(250);
      }
      return '';
    };
    const state = async (id: string) => (await req<OutputsData>('output.list')).outputs.find((x) => x.id === id);
    const list = () => req<ConfigSnapshot>('config.list');
    const check = async (id: string, data?: Record<string, unknown>) => (await req<{ findings: PresetFinding[] }>('preset.check', data ? { id, data } : { id })).findings;
    const has = (f: PresetFinding[], code: string) => f.some((x) => x.code === code);
    const create = async (profileId: string, name: string, adapter: string, server: string, extra: Record<string, unknown> = {}) =>
      (await req<{ id: string }>('config.create', { kind: 'streamPreset', addToProfileId: profileId, data: { name, service: { adapter, settings: { server } }, ...extra } })).id;
    const scenario1 = async () => {
      const plat = (await req<{ platforms: PlatformInfo[] }>('platform.list')).platforms;
      const ids = plat.map((p) => p.id).join(',');
      add('catalog: custom-rtmp, youtube, twitch, flextv, chzzk, soop', ids === 'custom-rtmp,youtube,twitch,flextv,chzzk,soop', ids);
      add('only custom + youtube + twitch are marked verified', plat.filter((p) => p.verified).map((p) => p.id).join() === 'custom-rtmp,youtube,twitch');
      add('verified entry carries source + date', !!plat.find((p) => p.id === 'youtube')?.source.startsWith('https://') && !!plat.find((p) => p.id === 'youtube')?.checked);
      add('catalog holds no server addresses/keys except an official hint on verified entries', plat.every((p) => (p.verified ? true : p.serverHint === '')) && !/rtmps?:\/\//.test(JSON.stringify(plat.map((p) => ({ ...p, serverHint: '' })))), plat.map((p) => p.serverHint).join('|'));

      let c = await list();
      const active = c.activeProfileId;
      const prof = c.items.profile.find((p) => p.id === active) as ProfileDoc;
      const base = c.items.streamPreset.length;

      // --- validation of adapter + server
      const yt = await create(active, 'P6 YouTube', 'youtube', 'rtmp://127.0.0.1:1936/live');
      c = await list();
      add('adapter youtube stored', (c.items.streamPreset.find((x) => x.id === yt) as StreamPresetDoc).service.adapter === 'youtube');
      await refused('unknown adapter refused', 'config.update', { kind: 'streamPreset', id: yt, data: { service: { adapter: 'bogus-platform' } } }, 'invalid');
      for (const bad of ['http://x/live', 'rtmp://', 'rtmp://u:p@127.0.0.1/live', 'rtmp://127.0.0.1/live?key=abc', 'rtmp://127.0.0.1/a b', 'rtmp://@/live', 'rtmps:///live', 'rtmp://127.0.0.1/live#k'])
        // eslint-disable-next-line no-await-in-loop
        await refused(`server refused: ${bad}`, 'config.update', { kind: 'streamPreset', id: yt, data: { service: { settings: { server: bad } } } }, 'invalid');
      await req('config.update', { kind: 'streamPreset', id: yt, data: { service: { settings: { server: 'rtmps://127.0.0.1:1938/live' } } } });
      add('rtmps:// address accepted', true);
      await req('config.update', { kind: 'streamPreset', id: yt, data: { service: { settings: { server: 'rtmp://127.0.0.1:1936/live' } } } });

      // --- findings
      await req('secret.set', { presetId: yt, value: 'bs-p6-yt' });
      let f = await check(yt);
      add('plain rtmp + youtube -> plain_rtmp warning, key ok', has(f, 'plain_rtmp') && !has(f, 'no_key'), JSON.stringify(f.map((x) => x.code)));
      add('same encoder settings as an active destination -> encoder_shared', has(f, 'encoder_shared'));
      const draftOf = async (patch: Record<string, unknown>) => ({ ...((await list()).items.streamPreset.find((x) => x.id === yt) as unknown as Record<string, unknown>), ...patch });
      f = await check(yt, await draftOf({ video: { encoder: 'x264', width: 1920, height: 1080, fpsDivisor: 1, bitrateKbps: 3000, keyintSec: 6 } }));
      add('youtube 1080p60 @3000 kbps -> below minimum (6000)', f.some((x) => x.code === 'bitrate_below_min' && x.a === '6000' && x.b === '3000'), JSON.stringify(f));
      add('keyframe 6 s -> keyint_over', has(f, 'keyint_over'));
      f = await check(yt, await draftOf({ video: { encoder: 'x264', width: 1920, height: 1080, fpsDivisor: 2, bitrateKbps: 4500, keyintSec: 2 } }));
      add('youtube 1080p30 @4500 -> below minimum (5000)', f.some((x) => x.code === 'bitrate_below_min' && x.a === '5000'), JSON.stringify(f));
      f = await check(yt, await draftOf({ video: { encoder: 'x264', width: 1920, height: 1080, fpsDivisor: 1, bitrateKbps: 12000, keyintSec: 2 } }));
      add('1080p60 @12000 -> only the recommendation hint', has(f, 'bitrate_below_rec') && !has(f, 'bitrate_below_min'));
      f = await check(yt, await draftOf({ service: { adapter: 'chzzk', settings: { server: 'rtmps://127.0.0.1:1938/live' } } }));
      add('chzzk -> unverified notice, rtmps -> tls note, no youtube rules', has(f, 'unverified') && has(f, 'tls') && !has(f, 'bitrate_below_min'));
      f = await check(yt, await draftOf({ service: { adapter: 'custom-rtmp', settings: { server: '' } } }));
      add('empty server -> server_missing error', has(f, 'server_missing'));
      f = await check(yt, await draftOf({ service: { adapter: 'custom-rtmp', settings: { server: 'rtmp://a:b@h/x' } } }));
      add('user info in address -> server_userinfo error', has(f, 'server_userinfo'));
      f = await check(yt, await draftOf({ reconnect: { enabled: false, retryDelaySec: 2, maxRetries: 25 } }));
      add('reconnect off -> note', has(f, 'no_reconnect'));

      // --- empty address = draft that cannot start
      const sc = await create(active, 'P6 SOOP draft', 'soop', '');
      await req('secret.set', { presetId: sc, value: 'bs-p6-soop' });
      await refused('empty address cannot start (no_server)', 'output.start', { id: sc }, 'no_server');
      const nk = await create(active, 'P6 no key', 'custom-rtmp', 'rtmp://127.0.0.1:1937/live');
      await refused('no key cannot start (no_key)', 'output.start', { id: nk }, 'no_key');
      f = await check(nk);
      add('check reports no_key', has(f, 'no_key'));

      // --- UI renders the platform fields + findings
      openConfig('streamPreset', yt);
      await sleep(1500);
      const sel = document.querySelector<HTMLSelectElement>('[data-testid=platform-select]');
      add('config dialog shows platform select (youtube)', sel?.value === 'youtube', sel?.value ?? 'missing');
      add('config dialog shows adapter note + findings', !!document.querySelector('[data-testid=platform-note]') && !!document.querySelector('[data-testid=preset-findings] li'));

      // --- streaming: custom adapter + youtube adapter to local servers, one dead target
      const dead = await create(active, 'P6 dead', 'custom-rtmp', 'rtmp://127.0.0.1:1999/live', { reconnect: { enabled: true, retryDelaySec: 1, maxRetries: 2 } });
      await req('secret.set', { presetId: dead, value: 'bs-p6-dead' });
      const a = c.items.streamPreset.find((x) => x.name === 'Local A') as StreamPresetDoc;
      await req('output.start', { id: a.id });
      await req('output.start', { id: yt });
      await req('output.start', { id: dead });
      const sA = await waitState(a.id, ['Streaming']);
      const sY = await waitState(yt, ['Streaming']);
      add('custom-rtmp destination streams', sA === 'Streaming');
      add('youtube-adapter destination streams (local server)', sY === 'Streaming');
      const sD = await waitState(dead, ['Failed', 'Reconnecting']);
      add('dead destination fails/reconnects on its own', sD === 'Failed' || sD === 'Reconnecting', sD);
      await sleep(6000);
      const oa = await state(a.id);
      const oy = await state(yt);
      add('fault isolation: A and YouTube still streaming', oa?.state === 'Streaming' && oy?.state === 'Streaming', `${oa?.state}/${oy?.state}`);
      // server-side receipt is checked by tests/harness/desktop/poll-mtx.sh (MediaMTX API, outside the page)
      await say('PLATFORMTEST HOLD streaming A + youtube-adapter (B) for 12 s');
      await sleep(12000);
      await req('output.stop', { id: yt });
      add('stop youtube destination alone', (await waitState(yt, ['Idle'])) === 'Idle');
      add('A unaffected by that stop', (await state(a.id))?.state === 'Streaming');
      await req('output.stop', { id: a.id });
      await waitState(a.id, ['Idle']);
      await req('output.stop', { id: dead }).catch(() => undefined);
      await waitState(dead, ['Idle', 'Failed']);
      const o = await state(dead);
      add('dead destination error text carries no key', !(o?.lastError ?? '').includes('bs-p6-dead'), o?.lastError ?? '');

      // --- secrets never in the config snapshot
      c = await list();
      const j = JSON.stringify(c);
      add('snapshot has no key values', !/bs-p6-|bs-ms-/.test(j));
      add('presets with adapters kept in profile', c.items.streamPreset.length === base + 4 && prof.outputs.length >= 3, `${c.items.streamPreset.length}`);
    };

    const scenario2 = async () => {
      const c = await list();
      const yt = c.items.streamPreset.find((x) => x.name === 'P6 YouTube') as StreamPresetDoc | undefined;
      const sp = c.items.streamPreset.find((x) => x.name === 'P6 SOOP draft') as StreamPresetDoc | undefined;
      add('restored: youtube adapter + server', yt?.service.adapter === 'youtube' && yt.service.settings.server === 'rtmp://127.0.0.1:1936/live', yt?.service.adapter);
      add('restored: soop draft with empty address', sp?.service.adapter === 'soop' && sp.service.settings.server === '');
      add('restored: keys present for both', !!yt && !!sp && c.secrets.some((s) => s.id === yt.id) && c.secrets.some((s) => s.id === sp.id));
      if (sp) await refused('restored draft still cannot start (no_server)', 'output.start', { id: sp.id }, 'no_server');
      if (yt) {
        const f = await check(yt.id);
        add('check works after restart', f.some((x) => x.code === 'plain_rtmp'));
      }
      // clean up what scenario 1 made
      const mine = c.items.streamPreset.filter((p) => p.name.startsWith('P6 '));
      const profile = c.items.profile.find((p) => p.id === c.activeProfileId) as ProfileDoc;
      await req('config.update', { kind: 'profile', id: profile.id, data: { outputs: profile.outputs.filter((o) => !mine.some((x) => x.id === o.streamPresetId)) } });
      for (const x of mine)
        // eslint-disable-next-line no-await-in-loop
        await req('config.delete', { kind: 'streamPreset', id: x.id });
      const after = await list();
      add('test presets deleted with their keys', !after.items.streamPreset.some((p) => p.name.startsWith('P6 ')) && after.secrets.length === 3, `presets ${after.items.streamPreset.length}, keys ${after.secrets.length}`);
    };

    // 3: RTMPS to a local MediaMTX with a SELF-SIGNED certificate (127.0.0.1:1938): the
    // certificate check must refuse it; nothing may be published (tests/harness/desktop/run-rtmps-test.sh).
    const scenario3 = async () => {
      const c = await list();
      const id = await create(c.activeProfileId, 'P6 RTMPS selfsigned', 'custom-rtmp', 'rtmps://127.0.0.1:1938/live', { reconnect: { enabled: true, retryDelaySec: 1, maxRetries: 1 } });
      await req('secret.set', { presetId: id, value: 'bs-p6-tls' });
      await req('output.start', { id });
      let streaming = false;
      let last = '';
      for (let i = 0; i < 40; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        const o = await state(id);
        if (o?.state === 'Streaming') streaming = true;
        last = o?.lastError ?? last;
        if (o?.state === 'Failed') break;
        // eslint-disable-next-line no-await-in-loop
        await sleep(500);
      }
      const o = await state(id);
      add('self-signed RTMPS server is refused (never Streaming)', !streaming && o?.state === 'Failed', `${o?.state} ${last}`);
      add('error text names the certificate problem and carries no key', /cert|ssl|tls|인증서/i.test(last) && !last.includes('bs-p6-tls'), last);
      const prof = c.items.profile.find((p) => p.id === c.activeProfileId) as ProfileDoc;
      await req('config.update', { kind: 'profile', id: prof.id, data: { outputs: prof.outputs } });
      await req('config.delete', { kind: 'streamPreset', id });
    };

    void (mode === 3 ? scenario3() : mode === 2 ? scenario2() : scenario1())
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(() => {
        setDone(true);
        const failed = log.filter((x) => !x.ok).length;
        void say(`PLATFORMTEST RESULT mode=${mode} passed=${log.length - failed}/${log.length}`).then(() => {
          if (new URLSearchParams(window.location.search).get('autoQuit') === '1') void bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
        });
      });
  }, [bridge, mode, openConfig]);

  const failed = steps.filter((s) => !s.ok).length;
  return (
    <div className="config-test small mono" data-testid="platform-test">
      <strong>
        platformTest {mode}: {done ? `done, ${steps.length - failed}/${steps.length} passed` : 'running…'}
      </strong>
      {steps.map((s, i) => (
        <div key={i} className={s.ok ? '' : 'output__error'}>
          {s.ok ? 'PASS' : 'FAIL'} {s.name} {s.detail && `— ${s.detail.slice(0, 90)}`}
        </div>
      ))}
    </div>
  );
}
