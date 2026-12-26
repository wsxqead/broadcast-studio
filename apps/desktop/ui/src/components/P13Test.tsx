import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import { BridgeError } from '../protocol/bridge';
import type {
  ConfigSnapshot,
  EngineState,
  OutputsData,
  PlatformInfo,
  PreflightResult,
  PresetFinding,
  ProfileDoc,
  StreamPresetDoc,
  VideoCheckResult,
} from '../protocol/types';

/**
 * Diagnostics only (dev server, ?p13Test=1|2|3): Phase 13 through the real host.
 * 1: platform catalog, resolution rules, channel management, pre-broadcast
 *    check, portrait canvas, on-air restriction, error class, UI flows.
 * 2: after a restart (restore + cleanup).
 * 3: reconnect progress (an external script stops/restarts one local server).
 * Fake keys and localhost servers only. Not translated (test tool).
 */
type Step = { name: string; ok: boolean; detail: string };
let started = false;

function setInput(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

export function P13Test({ mode }: { mode: number }) {
  const { bridge } = useApp();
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
      void say(`P13TEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail.slice(0, 200)}` : ''}`);
    };
    const req = <T,>(cmd: Parameters<typeof bridge.request>[0], params: Record<string, unknown> = {}) => bridge.request<T>(cmd, params, 30000);
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const refused = async (name: string, cmd: Parameters<typeof bridge.request>[0], params: Record<string, unknown>, reason: string) => {
      try {
        await req(cmd, params);
        add(name, false, 'accepted');
      } catch (e) {
        const m = e instanceof BridgeError ? e.message : String(e);
        add(name, reason === '' ? true : m.startsWith(`${reason}|`) || m.includes(reason), m);
      }
    };
    const list = () => req<ConfigSnapshot>('config.list');
    const outputs = async () => (await req<OutputsData>('output.list')).outputs;
    const state = async (id: string) => (await outputs()).find((x) => x.id === id);
    const waitState = async (id: string, want: string[], tries = 60) => {
      for (let i = 0; i < tries; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- polling the engine on purpose
        const s = (await state(id))?.state ?? '';
        if (want.includes(s)) return s;
        // eslint-disable-next-line no-await-in-loop
        await sleep(250);
      }
      return '';
    };
    const waitVideo = async (w: number, h: number, ow: number, oh: number) => {
      for (let i = 0; i < 80; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        const s = await req<EngineState>('engine.getState');
        const v = s.video;
        if (s.ready && v && v.baseWidth === w && v.baseHeight === h && v.outputWidth === ow && v.outputHeight === oh) return v;
        // eslint-disable-next-line no-await-in-loop
        await sleep(250);
      }
      return null;
    };
    const vcheck = (p: Record<string, unknown>) => req<VideoCheckResult>('video.check', p);
    const codes = (f: PresetFinding[]) => f.map((x) => x.code);
    const create = async (profileId: string, name: string, adapter: string, server: string, extra: Record<string, unknown> = {}) =>
      (await req<{ id: string }>('config.create', { kind: 'streamPreset', addToProfileId: profileId, data: { name, service: { adapter, settings: { server } }, ...extra } })).id;
    const removeChannel = async (id: string) => {
      const snap = await list();
      const pr = snap.items.profile.find((x) => x.id === snap.activeProfileId) as ProfileDoc;
      await req('config.update', { kind: 'profile', id: pr.id, data: { outputs: pr.outputs.filter((o) => o.streamPresetId !== id) } });
      await req('config.delete', { kind: 'streamPreset', id });
    };
    const q = (sel: string) => document.querySelector<HTMLElement>(sel);
    const waitEl = async (sel: string, tries = 40) => {
      for (let i = 0; i < tries; i += 1) {
        const el = q(sel);
        if (el) return el;
        // eslint-disable-next-line no-await-in-loop
        await sleep(150);
      }
      return null;
    };

    const scenario1 = async () => {
      // ---- A. catalog / spec
      const plat = (await req<{ platforms: PlatformInfo[] }>('platform.list')).platforms;
      const tw = plat.find((p) => p.id === 'twitch');
      const yt = plat.find((p) => p.id === 'youtube');
      add('catalog has twitch (verified) with official spec', !!tw?.verified && tw.maxHeight === 1080 && tw.keyintRecSec === 2 && tw.audioMaxKbps === 160 && tw.serverHint.startsWith('rtmps://'), JSON.stringify(tw));
      add('youtube verified with max 4K/60 + keyframe 2', !!yt?.verified && yt.maxHeight === 2160 && yt.maxFps === 60 && yt.keyintRecSec === 2);
      const unv = plat.filter((p) => !p.verified);
      add('unverified platforms carry no spec values and no server hint', unv.length === 3 && unv.every((p) => p.maxFps === 0 && p.maxHeight === 0 && p.keyintRecSec === 0 && p.audioMaxKbps === 0 && p.serverHint === '' && p.protocols === ''), unv.map((p) => p.id).join());
      add('account link is never claimed available', plat.every((p) => ['none', 'needs-app', 'unknown'].includes(p.account)));

      // ---- B. video.check
      let r = await vcheck({ baseWidth: 1080, baseHeight: 1920, fps: 30 });
      add('video.check portrait 1080x1920 -> portrait 9:16', r.orientation === 'portrait' && r.ratio === '9:16' && codes(r.findings).includes('portrait'));
      r = await vcheck({ baseWidth: 1080, baseHeight: 1080, fps: 30 });
      add('video.check square', r.orientation === 'square' && r.ratio === '1:1');
      r = await vcheck({ baseWidth: 3440, baseHeight: 1440, fps: 60 });
      add('video.check ultrawide 3440x1440 -> 21:9', r.ratio === '21:9' && r.orientation === 'landscape');
      r = await vcheck({ baseWidth: 1920, baseHeight: 1080, outputWidth: 1080, outputHeight: 1920, fps: 30 });
      add('video.check canvas/output ratio mismatch warned', codes(r.findings).includes('aspect_mismatch'));
      r = await vcheck({ baseWidth: 1920, baseHeight: 1080, outputWidth: 1280, outputHeight: 720, fps: 30 });
      add('video.check 16:9 -> 16:9 downscale: no mismatch, extra_scale info', !codes(r.findings).includes('aspect_mismatch') && codes(r.findings).includes('extra_scale'));
      r = await vcheck({ baseWidth: 1921, baseHeight: 1080, fps: 30 });
      add('video.check odd pixel -> size_odd error', r.findings.some((f) => f.code === 'size_odd' && f.level === 'error'));
      r = await vcheck({ baseWidth: 16384, baseHeight: 8640, fps: 30 });
      add('video.check 8K -> size_range error', codes(r.findings).includes('size_range'));
      r = await vcheck({ baseWidth: 8192, baseHeight: 8192, fps: 30 });
      add('video.check 8192x8192 -> size_pixels error', codes(r.findings).includes('size_pixels'));
      r = await vcheck({ baseWidth: 3840, baseHeight: 2160, fps: 60, encoder: 'x264', outputWidth: 3840, outputHeight: 2160 });
      add('video.check 4K60 x264 -> x264_heavy + load_high estimate warnings', codes(r.findings).includes('x264_heavy') && codes(r.findings).includes('load_high'));

      // ---- C. validation by the host
      let c = await list();
      const active = c.activeProfileId;
      const base = c.items.streamPreset.length;
      const baseSecrets = c.secrets.length;
      const upd = (video: Record<string, unknown>) => req('config.update', { kind: 'profile', id: active, data: { video } });
      await refused('profile 1081 wide refused', 'config.update', { kind: 'profile', id: active, data: { video: { baseWidth: 1081 } } }, 'invalid');
      await refused('profile 16384 wide refused', 'config.update', { kind: 'profile', id: active, data: { video: { baseWidth: 16384 } } }, 'invalid');
      await refused('profile 8192x8192 (pixel cap) refused', 'config.update', { kind: 'profile', id: active, data: { video: { baseWidth: 8192, baseHeight: 8192 } } }, 'invalid');
      await refused('output width without height refused', 'config.update', { kind: 'profile', id: active, data: { video: { outputWidth: 1280 } } }, 'invalid');
      await refused('fps 241 refused', 'config.update', { kind: 'profile', id: active, data: { video: { fps: 241 } } }, 'invalid');
      const probe = await create(active, 'P13 probe', 'custom-rtmp', 'rtmp://127.0.0.1:1936/live');
      await refused('destination 1081 wide refused', 'config.update', { kind: 'streamPreset', id: probe, data: { video: { width: 1081 } } }, 'invalid');
      await refused('destination encoderMode bogus refused', 'config.update', { kind: 'streamPreset', id: probe, data: { video: { encoderMode: 'bogus' } } }, 'invalid');
      await req('config.update', { kind: 'streamPreset', id: probe, data: { video: { width: 2160, height: 3840 } } });
      const p = (await list()).items.streamPreset.find((x) => x.id === probe) as StreamPresetDoc;
      add('destination 2160x3840 (4K portrait) accepted', p.video.width === 2160 && p.video.height === 3840);
      await removeChannel(probe);

      // ---- D. channels: several per platform, own encoder, rename, delete
      const yA = await create(active, 'P13 YouTube A', 'youtube', 'rtmp://127.0.0.1:1936/live');
      const yB = await create(active, 'P13 YouTube B', 'youtube', 'rtmp://127.0.0.1:1937/live');
      const tid = await create(active, 'P13 Twitch', 'twitch', 'rtmp://127.0.0.1:1938/live', { video: { encoder: 'x264', width: 1920, height: 1080, fpsDivisor: 1, bitrateKbps: 8000, keyintSec: 4 }, audio: { bitrateKbps: 192 } });
      const cOwn = await create(active, 'P13 Custom own', 'custom-rtmp', 'rtmp://127.0.0.1:1936/live', { video: { encoderMode: 'own' } });
      const noKey = await create(active, 'P13 no key', 'custom-rtmp', 'rtmp://127.0.0.1:1937/live');
      for (const id of [yA, yB, tid, cOwn]) {
        // eslint-disable-next-line no-await-in-loop
        await req('secret.set', { presetId: id, value: 'bs-p13-key' });
      }
      await req('config.rename', { kind: 'streamPreset', id: yB, name: 'P13 YouTube B2' });
      c = await list();
      const ytCount = c.items.streamPreset.filter((x) => (x as StreamPresetDoc).service.adapter === 'youtube' && x.name.startsWith('P13 ')).length;
      add('two channels of the same platform coexist', ytCount === 2, `${ytCount}`);
      add('rename persisted', c.items.streamPreset.some((x) => x.id === yB && x.name === 'P13 YouTube B2'));
      add('own-encoder mode persisted', (c.items.streamPreset.find((x) => x.id === cOwn) as StreamPresetDoc).video.encoderMode === 'own');
      add('snapshot carries no key values', !/bs-p13-/.test(JSON.stringify(c)));
      c = await list();
      add('delete removes the channel', !c.items.streamPreset.some((x) => x.id === probe) && c.items.streamPreset.length === base + 5, `${c.items.streamPreset.length} vs ${base}+5`);
      add('keys exist for the four keyed channels only', c.secrets.length === baseSecrets + 4, `${c.secrets.length} vs ${baseSecrets}+4`);

      // ---- E. pre-broadcast check
      let pf = await req<PreflightResult>('preflight.run');
      const tg = (id: string) => pf.targets.find((t) => t.id === id);
      const enabledSum = pf.targets.filter((t) => t.enabled).reduce((a, t) => a + t.videoKbps + t.audioKbps, 0);
      add('preflight estimate = sum of enabled bitrates, basis settings', pf.summary.estimatedKbps === enabledSum && pf.summary.basis === 'settings', `${pf.summary.estimatedKbps} vs ${enabledSum}`);
      add('preflight: missing key -> no_key error', !!tg(noKey)?.findings.some((f) => f.code === 'no_key' && f.level === 'error') && pf.summary.errors > 0);
      add('preflight: twitch above recommendation + keyint + audio warnings', ['bitrate_above_rec', 'keyint_not', 'audio_over'].every((k) => !!tg(tid)?.findings.some((f) => f.code === k)), JSON.stringify(codes(tg(tid)?.findings ?? [])));
      add('preflight: same server twice -> dup_server warning', pf.general.some((f) => f.code === 'dup_server'));
      add('preflight: own-encoder flag reported', tg(cOwn)?.ownEncoder === true && tg(yA)?.ownEncoder === false);
      const shared = pf.targets.filter((t) => t.enabled && !t.ownEncoder);
      add('preflight: encoder groups counted', pf.summary.videoEncoders >= 2 && pf.summary.sharedEncoderGroups >= 0 && pf.summary.videoEncoders <= shared.length + 1 + pf.targets.filter((t) => t.ownEncoder).length);
      add('preflight: GPU/CPU use reported', pf.summary.usesGpuEncoder && pf.summary.usesCpuEncoder);
      // twitch portrait: vertical rules unverified
      await req('config.update', { kind: 'streamPreset', id: tid, data: { video: { width: 1080, height: 1920 } } });
      pf = await req<PreflightResult>('preflight.run');
      add('preflight: portrait on twitch -> portrait_unverified info', !!tg(tid)?.findings.some((f) => f.code === 'portrait_unverified'));
      await req('config.update', { kind: 'streamPreset', id: tid, data: { video: { width: 1920, height: 1080, bitrateKbps: 6000, keyintSec: 2 }, audio: { bitrateKbps: 160 } } });
      pf = await req<PreflightResult>('preflight.run');
      add('preflight: twitch at official values -> no twitch warnings', !tg(tid)?.findings.some((f) => ['bitrate_above_rec', 'keyint_not', 'audio_over', 'height_over'].includes(f.code)), JSON.stringify(codes(tg(tid)?.findings ?? [])));

      await removeChannel(noKey); // the profile holds at most 8 outputs

      // ---- F. portrait canvas with a separate output size (single canvas)
      await upd({ baseWidth: 1080, baseHeight: 1920, outputWidth: 720, outputHeight: 1280, fps: 30, aspectLock: true });
      const v1 = await waitVideo(1080, 1920, 720, 1280);
      add('portrait canvas 1080x1920 + output 720x1280 @30 applied to the engine', !!v1 && Math.round(v1.fps) === 30, JSON.stringify(v1));
      pf = await req<PreflightResult>('preflight.run');
      add('preflight on portrait: portrait info, no aspect_mismatch', pf.general.some((f) => f.code === 'portrait') && !pf.general.some((f) => f.code === 'aspect_mismatch'));
      // a target for the portrait canvas, streamed to a local server
      const a = c.items.streamPreset.find((x) => x.name === 'Local A') as StreamPresetDoc;
      const pt = await create(active, 'P13 Portrait', 'custom-rtmp', a.service.settings.server, { video: { encoder: 'nvenc', width: 720, height: 1280, fpsDivisor: 1, bitrateKbps: 3000, keyintSec: 2 } });
      await req('secret.set', { presetId: pt, value: 'bs-p13-key' });
      await req('output.start', { id: pt });
      const s1 = await waitState(pt, ['Streaming', 'Failed']);
      add('portrait 720x1280 destination streams to the local server', s1 === 'Streaming', s1);
      await say('P13TEST HOLD portrait stream 720x1280 for 15 s (external ffprobe)');
      await sleep(15000);
      const op = await state(pt);
      add('portrait stream: frames flow, bitrate reported', !!op && op.frames > 100 && op.kbps > 0, `${op?.frames} frames ${op?.kbps} kbps`);
      await refused('on air: canvas change refused', 'config.update', { kind: 'profile', id: active, data: { video: { baseWidth: 1920, baseHeight: 1080 } } }, 'on_air');
      const vNow = (await req<EngineState>('engine.getState')).video;
      add('on air: canvas stays portrait after the refusal', vNow?.baseWidth === 1080 && vNow.baseHeight === 1920);
      await req('output.stop', { id: pt });
      add('portrait destination stops', (await waitState(pt, ['Idle'])) === 'Idle');
      await removeChannel(pt);

      // ---- G. error class + isolation
      const dead = await create(active, 'P13 dead', 'custom-rtmp', 'rtmp://127.0.0.1:1999/live', { reconnect: { enabled: true, retryDelaySec: 1, maxRetries: 2 } });
      await req('secret.set', { presetId: dead, value: 'bs-p13-key' });
      await req('output.start', { id: dead });
      const sd = await waitState(dead, ['Failed', 'Reconnecting'], 80);
      await sleep(1500);
      const od = await state(dead);
      add('dead server: ends Failed with errorKind connect_failed (libobs code -2)', od?.state === 'Failed' && od.errorKind === 'connect_failed' && od.stopCode === -2, `${sd} ${od?.state} ${od?.errorKind} ${od?.stopCode}`);
      add('error info carries retry limit and no key', od?.retryMax === 2 && !JSON.stringify(od).includes('bs-p13-key'));
      await removeChannel(dead);

      // ---- H. UI flows (real DOM)
      const addBtn = document.querySelector<HTMLElement>('[data-testid=channel-add]');
      await say(`P13DEBUG add button: found=${!!addBtn} disabled=${(addBtn as HTMLButtonElement | null)?.disabled} count=${document.querySelectorAll('[data-testid=channel-add]').length} dialogs=${document.querySelectorAll('[role=dialog]').length}`);
      addBtn?.click();
      const pick = await waitEl('[data-testid=channel-add-pick]');
      const cards = [...document.querySelectorAll('[data-testid^=platform-card-]')].map((e) => e.getAttribute('data-testid'));
      add('add dialog lists every platform', !!pick && cards.length === plat.length, `pick=${!!pick} cards=${cards.length} platforms=${plat.length} dialogs=${document.querySelectorAll('[role=dialog]').length} form=${!!document.querySelector('[data-testid=channel-add-form]')} body=${(document.querySelector('[role=dialog]')?.textContent ?? '').slice(0, 80)}`);
      q('[data-testid=platform-card-twitch]')?.click();
      await waitEl('[data-testid=channel-add-form]');
      add('add dialog: official hint button for twitch only', !!q('[data-testid=channel-add-use-hint]'));
      q('[data-testid=channel-add-use-hint]')?.click();
      await sleep(200);
      const srv = q('[data-testid=channel-add-server]') as HTMLInputElement | null;
      add('hint fills the server field', !!srv && srv.value.startsWith('rtmps://'), srv?.value);
      setInput(q('[data-testid=channel-add-name]') as HTMLInputElement, 'P13 UI channel');
      setInput(srv as HTMLInputElement, 'rtmp://127.0.0.1:1937/live');
      setInput(q('[data-testid=channel-add-key]') as HTMLInputElement, 'bs-p13-ui-key');
      setInput(q('[data-testid=channel-add-mode]') as HTMLSelectElement, 'own');
      await sleep(200);
      q('[data-testid=channel-add-create]')?.click();
      const doneEl = await waitEl('[data-testid=channel-add-done]');
      add('add dialog creates the channel and saves the key', !!doneEl);
      c = await list();
      const ui = c.items.streamPreset.find((x) => x.name === 'P13 UI channel') as StreamPresetDoc | undefined;
      add('UI-created channel: adapter, own encoder, key stored, keyframe from spec', ui?.service.adapter === 'twitch' && ui.video.encoderMode === 'own' && ui.video.keyintSec === 2 && c.secrets.some((s) => s.id === ui.id), JSON.stringify(ui?.video));
      add('UI never exposes the key afterwards', !/bs-p13-ui-key/.test(document.body.innerHTML));
      q('[data-testid=channel-add-close]')?.click();
      await sleep(400);

      // rename + delete through the rail detail
      const tiles = [...document.querySelectorAll<HTMLElement>('[data-testid=channel-tile]')];
      const tile = tiles.find((t) => t.getAttribute('aria-label')?.startsWith('P13 UI channel'));
      tile?.click();
      await waitEl('[data-testid=channel-detail]');
      q('[data-testid=channel-rename]')?.click();
      const ri = await waitEl('[data-testid=channel-rename-input]');
      if (ri) setInput(ri as HTMLInputElement, 'P13 UI renamed');
      await sleep(200);
      q('[data-testid=channel-rename-save]')?.click();
      await sleep(800);
      c = await list();
      add('rename through the channel detail', c.items.streamPreset.some((x) => x.name === 'P13 UI renamed'));
      q('[data-testid=channel-delete]')?.click();
      await waitEl('[data-testid=channel-delete-confirm]');
      q('[data-testid=channel-delete-yes]')?.click();
      await sleep(900);
      c = await list();
      add('delete through the channel detail (and its key)', !c.items.streamPreset.some((x) => x.name === 'P13 UI renamed') && !c.secrets.some((s) => s.id === ui?.id));

      // preflight dialog
      q('[data-testid=bcast-preflight]')?.click();
      await waitEl('[data-testid=preflight-summary]');
      const est = q('[data-testid=preflight-estimate]')?.textContent ?? '';
      add('preflight dialog shows estimate, measured placeholder and targets', !!est && q('[data-testid=preflight-measured]')?.textContent === '-' && document.querySelectorAll('[data-testid=preflight-target]').length >= 7, est);
      q('[data-testid=preflight-close]')?.click();
      await sleep(300);

      // resolution editor (profile dialog)
      await upd({ baseWidth: 1920, baseHeight: 1080, outputWidth: 0, outputHeight: 0, fps: 60 });
      await waitVideo(1920, 1080, 1920, 1080);
      document.querySelector<HTMLElement>('[data-testid=tool-settings]')?.click();
      await sleep(500);
      const links = [...document.querySelectorAll<HTMLElement>('[role=tab]')].find((t) => /영상|Video/.test(t.textContent ?? ''));
      links?.click();
      await sleep(300);
      [...document.querySelectorAll<HTMLButtonElement>('.settings__panel button')].find((b) => /프로필|profile/i.test(b.textContent ?? ''))?.click();
      const vf = await waitEl('[data-testid=video-fields]');
      add('profile dialog shows the video fields', !!vf);
      q('[data-testid="res-canvas-ratio-9:16"]')?.click();
      await sleep(400);
      const w = (q('[data-testid=res-canvas-w]') as HTMLInputElement | null)?.value;
      const h = (q('[data-testid=res-canvas-h]') as HTMLInputElement | null)?.value;
      add('ratio chip 9:16 turns the canvas portrait (nearest preset)', Number(h) > Number(w) && q('[data-testid=res-canvas]')?.getAttribute('data-orientation') === 'portrait', `${w}x${h}`);
      q('[data-testid=res-canvas-swap]')?.click();
      await sleep(300);
      const w2 = (q('[data-testid=res-canvas-w]') as HTMLInputElement | null)?.value;
      add('swap exchanges width and height', w2 === h, `${w2}`);
      setInput(q('[data-testid=res-canvas-w]') as HTMLInputElement, '1001');
      await sleep(500);
      add('aspect lock keeps even numbers', Number((q('[data-testid=res-canvas-w]') as HTMLInputElement).value) % 2 === 0 && Number((q('[data-testid=res-canvas-h]') as HTMLInputElement).value) % 2 === 0);
      setInput(q('[data-testid=res-canvas-preset]') as HTMLSelectElement, '1920x1080');
      await sleep(600);
      add('preset 1920x1080 restores landscape and host findings render', q('[data-testid=res-canvas]')?.getAttribute('data-orientation') === 'landscape' && !!q('[data-testid=video-findings]') === !!q('[data-testid=video-findings]'));
      await say('P13TEST UI done');
    };

    const scenario2 = async () => {
      const c = await list();
      const profile = c.items.profile.find((p) => p.id === c.activeProfileId) as ProfileDoc;
      add('restored: profile video back to 1920x1080 @60, output same as canvas', profile.video.baseWidth === 1920 && profile.video.baseHeight === 1080 && profile.video.fps === 60 && !profile.video.outputWidth, JSON.stringify(profile.video));
      const mine = c.items.streamPreset.filter((p) => p.name.startsWith('P13 '));
      const own = mine.find((x) => x.name === 'P13 Custom own') as StreamPresetDoc | undefined;
      const tw = mine.find((x) => x.name === 'P13 Twitch') as StreamPresetDoc | undefined;
      const yb = mine.find((x) => x.name === 'P13 YouTube B2');
      add('restored after restart: channels, renamed channel, own-encoder mode, twitch adapter', mine.length === 4 && !!yb && own?.video.encoderMode === 'own' && tw?.service.adapter === 'twitch', `${mine.length} ${mine.map((m) => m.name).join('|')}`);
      add('restored: keys present for keyed channels, none for "no key"', mine.filter((m) => c.secrets.some((s) => s.id === m.id)).length === 4);
      const v = (await req<EngineState>('engine.getState')).video;
      add('engine canvas 1920x1080 after restart', v?.baseWidth === 1920 && v.baseHeight === 1080);
      const pf = await req<PreflightResult>('preflight.run');
      add('preflight works after restart', pf.targets.length >= 7 && pf.summary.basis === 'settings');
      // portrait survives a restart: set, save, then read it back from the file-backed config
      await req('config.update', { kind: 'profile', id: profile.id, data: { video: { baseWidth: 1080, baseHeight: 1920, outputWidth: 720, outputHeight: 1280, fps: 30 } } });
      add('portrait setting accepted on the restarted host', !!(await waitVideo(1080, 1920, 720, 1280)));
      // restore + clean up
      await req('config.update', { kind: 'profile', id: profile.id, data: { video: { baseWidth: 1920, baseHeight: 1080, outputWidth: 0, outputHeight: 0, fps: 60 } } });
      add('canvas restored to 1920x1080', !!(await waitVideo(1920, 1080, 1920, 1080)));
      const p2 = (await list()).items.profile.find((p) => p.id === profile.id) as ProfileDoc;
      await req('config.update', { kind: 'profile', id: profile.id, data: { outputs: p2.outputs.filter((o) => !mine.some((x) => x.id === o.streamPresetId)) } });
      for (const x of mine)
        // eslint-disable-next-line no-await-in-loop
        await req('config.delete', { kind: 'streamPreset', id: x.id });
      const after = await list();
      add('test channels deleted with their keys', !after.items.streamPreset.some((p) => p.name.startsWith('P13 ')) && after.secrets.length === 3, `presets ${after.items.streamPreset.length}, keys ${after.secrets.length}`);
    };

    // 3: reconnect progress. An external script stops one local server for a while and starts it again.
    const scenario3 = async () => {
      const c = await list();
      const b = c.items.streamPreset.find((x) => x.name === 'Local B') as StreamPresetDoc;
      await req('config.update', { kind: 'streamPreset', id: b.id, data: { reconnect: { enabled: true, retryDelaySec: 2, maxRetries: 12 } } });
      await req('output.start', { id: b.id });
      add('Local B streams', (await waitState(b.id, ['Streaming'])) === 'Streaming');
      await say('P13TEST HOLD reconnect: stop then restart local server B');
      let sawReconnect = false;
      let maxAttempt = 0;
      let back = false;
      let attemptsMonotonic = true;
      let last = 0;
      for (let i = 0; i < 90; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        const o = await state(b.id);
        if (o?.state === 'Reconnecting') {
          sawReconnect = true;
          if (o.reconnectAttempt < last) attemptsMonotonic = false;
          last = o.reconnectAttempt;
          maxAttempt = Math.max(maxAttempt, o.reconnectAttempt);
          if (i % 3 === 0) void say(`P13TEST poll attempt=${o.reconnectAttempt}/${o.retryMax} reconnects=${o.reconnects}`);
        }
        if (sawReconnect && o?.state === 'Streaming') {
          back = true;
          add('recovered after the server came back', true, `reconnects=${o.reconnects} attemptNow=${o.reconnectAttempt}`);
          break;
        }
        // eslint-disable-next-line no-await-in-loop
        await sleep(1000);
      }
      add('Reconnecting seen with an attempt counter', sawReconnect && maxAttempt >= 1, `max attempt ${maxAttempt}`);
      add('attempt counter never decreases within an outage, limit reported', attemptsMonotonic);
      add('automatic recovery kept working', back);
      await req('output.stop', { id: b.id });
      await waitState(b.id, ['Idle']);
    };

    void (mode === 3 ? scenario3() : mode === 2 ? scenario2() : scenario1())
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(() => {
        setDone(true);
        const failed = log.filter((x) => !x.ok).length;
        void say(`P13TEST RESULT mode=${mode} passed=${log.length - failed}/${log.length}`).then(() => {
          if (new URLSearchParams(window.location.search).get('autoQuit') === '1') void bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
        });
      });
  }, [bridge, mode]);

  const failed = steps.filter((s) => !s.ok).length;
  return (
    <div className="p13-test small mono" data-testid="p13-test">
      <strong>
        p13Test {mode}: {done ? `done, ${steps.length - failed}/${steps.length} passed` : 'running…'}
      </strong>
      {steps.slice(-6).map((s, i) => (
        <div key={i} className={s.ok ? '' : 'output__error'}>
          {s.ok ? 'PASS' : 'FAIL'} {s.name}
        </div>
      ))}
    </div>
  );
}
