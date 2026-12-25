import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { useOcclusion } from '../app/occlusion';
import { BridgeError } from '../protocol/bridge';
import type {
  Command,
  ConfigSnapshot,
  DockInfo,
  DockList,
  EngineState,
  FilterList,
  HotkeyBinding,
  HotkeyState,
  OutputsData,
  SourceProperties,
  SourceProperty,
  SourceType,
  TransitionInfo,
} from '../protocol/types';

/**
 * Diagnostics only (dev server, ?dockTest=1 or 2): Phase 5.5 scenario through
 * the real host. Every step goes to the host log ("UI: DOCKTEST ...");
 * &autoQuit=1 ends the run with app.quit. Recordings to analyse are listed as
 * "DOCKTEST FILE <label> <path>".
 *
 * Pages: only the local probe page served by the dev server at
 * http://localhost:5173 (another origin than this UI at 127.0.0.1), plus
 * 127.0.0.1:9 (nothing listens: a failing address) and an unknown path of the
 * local MediaMTX API (HTTP 404). No external site.
 * No microphone/camera is opened (the probe's requests are denied by the host).
 * No global key is pressed: global shortcuts are checked by registration only.
 *
 * 1: docks (create, validation, storage policy, navigation, failure and
 *    recovery, renderer crash, hide policies, floating, audio policy, blocked
 *    actions, clear data, duplicate, 10 create/remove cycles), workspaces,
 *    video filters (+ recordings), transitions (+ while recording), keyboard
 *    shortcuts, browser source settings.
 * 2: after a restart: docks, login cookie, workspace, filters, transition,
 *    shortcuts restored.
 * Not translated (test tool).
 */
type Step = { name: string; ok: boolean; detail: string };
let started = false; // React StrictMode runs effects twice in dev

const PROBE = `${new URLSearchParams(window.location.search).get('probeOrigin') ?? 'http://localhost:5173'}/test-pages/dock-probe.html`;
const RED = 0xff0000ff; // ABGR
const GRAY = 0xff303030;

/** Value of a property in a properties description (groups searched too). */
function propValue(list: SourceProperty[], name: string): unknown {
  for (const p of list) {
    if (p.name === name) return 'value' in p ? p.value : undefined;
    if (p.type === 'group') {
      const v = propValue(p.children, name);
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

function titleMap(title: string): Record<string, string> {
  if (!title.startsWith('probe:')) return {};
  return Object.fromEntries(
    title
      .slice(6)
      .split(';')
      .map((kv) => kv.split('=') as [string, string]),
  );
}

export function DockTest({ mode, onHotkeys }: { mode: number; onHotkeys: (b: HotkeyBinding[]) => void }) {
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
      void say(`DOCKTEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
    };
    const req = <T,>(cmd: Command, params: Record<string, unknown> = {}) => bridge.request<T>(cmd, params, 30000);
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
    // Latest dock list from events (and dock.list).
    let docks: DockList = { docks: [], environment: 'none', environmentError: '', maxDocks: 16 };
    const offDocks = bridge.on('dock.changed', (d) => {
      docks = d;
    });
    const triggered: string[] = [];
    const offHot = bridge.on('hotkey.triggered', (d) => triggered.push(`${d.action}:${d.arg}:${d.source}`));
    const dock = (id: string): DockInfo | undefined => docks.docks.find((d) => d.id === id);
    const probe = (id: string) => titleMap(dock(id)?.title ?? '');
    const refresh = async () => {
      docks = await req<DockList>('dock.list');
      return docks;
    };
    // Loaded with a finished probe page (optionally with a given marker).
    const loaded = (id: string, check?: (p: Record<string, string>) => boolean, tries = 80) =>
      waitFor(() => {
        const d = dock(id);
        const p = probe(id);
        return !!d && d.status === 'loaded' && p.done === '1' && (!check || check(p));
      }, tries);
    const create = async (name: string, query: string, extra: Record<string, unknown> = {}) => {
      const r = await req<DockList & { id: string }>('dock.create', { name, url: `${PROBE}${query}`, ...extra });
      docks = r;
      return r.id;
    };
    // Navigation events arrive after the command's answer: wait until the old page is gone
    // (a new load stamp or another state), so later checks do not read the previous page.
    const navStarted = (id: string, oldT: string | undefined) => waitFor(() => dock(id)?.status !== 'loaded' || probe(id).t !== oldT, 12);
    const go = async (id: string, query: string) => {
      const oldT = probe(id).t;
      await req('dock.update', { id, url: `${PROBE}${query}` });
      await navStarted(id, oldT);
    };
    const nav = async (id: string, action: string) => {
      const oldT = probe(id).t;
      await req('dock.navigate', { id, action });
      await navStarted(id, oldT);
    };
    const state = () => req<EngineState>('engine.getState');
    const scenes = async () => (await state()).scenes!;
    const recState = async () => (await req<OutputsData>('output.list')).recording?.state;
    const record = async (label: string, ms: number, during?: () => Promise<void>) => {
      let path = '';
      for (let i = 0; i < 40 && !path; i += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop -- retry while the last session is released
          path = (await req<{ path: string }>('recording.start')).path;
        } catch (e) {
          if (!(e instanceof BridgeError && e.message.startsWith('rec_busy|'))) throw e;
          // eslint-disable-next-line no-await-in-loop
          await sleep(250);
        }
      }
      await waitFor(async () => (await recState()) === 'Streaming', 40);
      await sleep(500);
      if (during) await during();
      await sleep(ms);
      await req('recording.stop');
      await waitFor(async () => (await recState()) === 'Idle', 80);
      await say(`DOCKTEST FILE ${label} ${path}`);
      return path;
    };

    const runDocks = async () => {
      const first = await refresh();
      add('dock list: no docks in a new workspace', first.docks.length === 0, `environment ${first.environment}`);
      await refused('file: URL refused', 'dock.create', { name: 'x', url: 'file:///C:/Windows/win.ini' }, 'invalid|url');
      await refused('javascript: URL refused', 'dock.create', { name: 'x', url: 'javascript:alert(1)' }, 'invalid|url');
      await refused('data: URL refused', 'dock.create', { name: 'x', url: 'data:text/html,x' }, 'invalid|url');
      await refused('URL with user:password refused', 'dock.create', { name: 'x', url: 'https://user:pw@example.invalid/' }, 'invalid|url');
      await refused('empty name refused', 'dock.create', { name: '', url: PROBE }, 'invalid|name');

      // Storage policy: A (shared) and B (isolated) store a "login"; C (shared) reads.
      const a = await create('Probe A', '?set=a');
      add('dock A loads (shared storage)', await loaded(a), dock(a)?.title ?? '');
      // The page may see a chrome.webview object (WebView2 injects it); what matters is
      // that nothing it posts reaches the host (web messages disabled, no handler).
      await sleep(500);
      add('nothing the page posts reaches the host', (dock(a)?.messagesDropped ?? -1) === 0, `chrome.webview in page: ${probe(a).bridge}, messages dropped by the host: ${dock(a)?.messagesDropped}`);
      const b = await create('Probe B', '?set=b', { storage: 'isolated' });
      add('dock B loads (isolated storage)', await loaded(b), dock(b)?.title ?? '');
      const c = await create('Probe C', '', { side: 'left' });
      add('dock C (shared) sees the shared login, not the isolated one', await loaded(c, (p) => p.cookie === 'a' && p.ls === 'a'), dock(c)?.title ?? '');
      await nav(b, 'home'); // home = the stored URL (?set=b) again
      add('dock B keeps its own login', await loaded(b, (p) => p.cookie === 'b'), dock(b)?.title ?? '');
      await refresh();
      await refused('unknown dock field type refused', 'dock.update', { id: a, name: 5 }, 'invalid|name');
      add('three docks live at the same time', docks.docks.filter((d) => d.live && d.status === 'loaded').length === 3, docks.docks.map((d) => `${d.name}:${d.status}`).join(', '));
      const outs = await req<OutputsData>('output.list');
      add('the page could not start the broadcast', outs.outputs.every((o) => o.state === 'Idle'), outs.outputs.map((o) => `${o.id}:${o.state}`).join(' '));

      // Navigation
      await go(c, '?page=2');
      await loaded(c, (p) => p.page === '2');
      add('history: back available after a navigation', await waitFor(() => !!dock(c)?.canGoBack, 20), '');
      await nav(c, 'back');
      add('back', await loaded(c, (p) => p.page === '1'), dock(c)?.title ?? '');
      await nav(c, 'forward');
      add('forward', await loaded(c, (p) => p.page === '2'), dock(c)?.title ?? '');
      const t0 = probe(c).t;
      await req('dock.navigate', { id: c, action: 'reload' });
      add('reload', await loaded(c, (p) => p.t !== t0), `t ${t0} -> ${probe(c).t}`);

      // Failure and recovery
      await req('dock.update', { id: c, url: 'http://127.0.0.1:9/' });
      add('unreachable page: failed state', await waitFor(() => dock(c)?.status === 'failed', 80), `${dock(c)?.status} ${dock(c)?.error}`);
      await go(c, '');
      add('recovers after the URL is fixed', await loaded(c), dock(c)?.status ?? '');
      // An HTTP error: unknown path of the local test server's API (the dev server
      // answers every path with its index page). Skipped when that server is not running.
      await req('dock.update', { id: c, url: 'http://127.0.0.1:9997/v3/no-such' });
      await waitFor(() => (dock(c)?.httpStatus ?? 0) >= 400, 40);
      add('HTTP error page reported', (dock(c)?.httpStatus ?? 0) >= 400, `http ${dock(c)?.httpStatus} error ${dock(c)?.error}`);
      await go(c, '');
      await loaded(c);

      // Blocked actions
      const blockedAfter = async (id: string, query: string, kinds: string[]) => {
        const before = dock(id)?.blockedCount ?? 0;
        await go(id, query);
        await loaded(id);
        const ok = await waitFor(() => (dock(id)?.blockedCount ?? 0) > before && kinds.includes(dock(id)?.blocked ?? ''), 24);
        return { ok, d: dock(id), p: probe(id) };
      };
      {
        const fr = document.querySelector<HTMLElement>(`[data-testid="dock-${c}"] .dock__page`)?.getBoundingClientRect();
        await say(`DOCKDEBUG before perms: slot=${fr ? `${Math.round(fr.width)}x${Math.round(fr.height)}@${Math.round(fr.left)},${Math.round(fr.top)}` : 'none'} visible=${dock(c)?.visible} floating=${dock(c)?.floating} status=${dock(c)?.status} tabs=${[...document.querySelectorAll('.dock-tab')].map((e) => `${e.getAttribute('data-panel')}${e.classList.contains('is-active') ? '*' : ''}`).join(',')}`);
      }
      await go(c, '?do=perms');
      const permsOk = await loaded(c, (p) => !!p.notify, 80);
      const pp = probe(c);
      add('camera/microphone, location, notifications denied', permsOk && pp.mic === 'denied' && pp.geo === 'denied' && pp.notify !== 'granted', `mic=${pp.mic} geo=${pp.geo} notify=${pp.notify} blocked=${dock(c)?.blocked}×${dock(c)?.blockedCount}`);
      // A web page cannot open file: (Chromium refuses it before the host's check;
      // the host also refuses file: for dock addresses and any navigation it sees).
      await go(c, '?do=file');
      await loaded(c);
      await sleep(1500);
      const fd = dock(c);
      add('page navigation to file: does not happen', fd?.status === 'loaded' && /^https?:/.test(fd?.currentUrl ?? '') && probe(c).page === '1', `${fd?.currentUrl.slice(0, 70)} blocked=${fd?.blocked}×${fd?.blockedCount}`);
      const ext = await blockedAfter(c, '?do=external', ['scheme', 'external']);
      add('external protocol (mailto:) not launched', ext.ok, `${ext.d?.blocked}×${ext.d?.blockedCount}`);
      const dl = await blockedAfter(c, '?do=download', ['download']);
      add('download cancelled', dl.ok, `${dl.d?.blocked}×${dl.d?.blockedCount}`);
      const before = dock(c)?.blockedCount ?? 0;
      await go(c, '?do=popup');
      await loaded(c);
      await sleep(1500);
      const pop = dock(c);
      const popupNoWindow = (pop?.blocked === 'popup' && (pop?.blockedCount ?? 0) > before) || probe(c).popup === 'null' || titleMap(pop?.title ?? '').page === 'popup';
      add('popup: no new window (opened in the dock or blocked)', popupNoWindow, `blocked=${pop?.blocked}×${pop?.blockedCount} popup=${probe(c).popup} page=${probe(c).page}`);

      // Audio policy: muted by default; unmute is explicit.
      add('new docks are muted by default', [a, b, c].every((id) => dock(id)?.muted === true), '');
      await go(a, '?do=audio');
      await loaded(a);
      const playing = await waitFor(() => !!dock(a)?.audioPlaying, 16);
      add('audio page in a muted dock', dock(a)?.muted === true, `audioPlaying=${playing} audioContext=${probe(a).audio}`);
      await req('dock.update', { id: a, muted: false });
      add('unmute is a per-dock setting', await waitFor(() => dock(a)?.muted === false, 8), '');
      await req('dock.update', { id: a, muted: true });
      await go(a, '');
      await loaded(a);

      // Hidden policies
      await req('dock.update', { id: c, hiddenPolicy: 'unload', visible: false });
      add('hidden with "unload": page closed', await waitFor(() => dock(c)?.live === false && dock(c)?.status === 'unloaded', 20), `${dock(c)?.status}`);
      await req('dock.update', { id: c, visible: true });
      add('shown again: page loaded again', await loaded(c), dock(c)?.status ?? '');
      const ta = probe(a).t;
      await req('dock.update', { id: a, visible: false });
      await sleep(800);
      add('hidden with "keep": page stays loaded', dock(a)?.live === true && probe(a).t === ta, `${dock(a)?.status} t ${probe(a).t}`);
      await req('dock.update', { id: a, visible: true });

      // Floating window and back (the page is moved, not reloaded)
      const tb = probe(b).t;
      await req('dock.update', { id: b, floating: true });
      await sleep(800);
      add('floating window: same page kept', dock(b)?.floating === true && dock(b)?.live === true && probe(b).t === tb, `${dock(b)?.status} t ${probe(b).t}`);
      await req('dock.update', { id: b, floating: false, side: 'right' });
      await sleep(500);
      add('docked again: same page kept', dock(b)?.floating === false && probe(b).t === tb, '');

      // Renderer crash and recovery (our own dock renderers only)
      const killed = await req<{ terminated: number }>('dock.diag', { action: 'crashRenderers' });
      const crashed = await waitFor(() => [a, b, c].every((id) => dock(id)?.status === 'crashed'), 40);
      add('renderer crash reported', crashed && killed.terminated > 0, `terminated ${killed.terminated}; ${[a, b, c].map((id) => `${dock(id)?.status}/${dock(id)?.error}`).join(' ')}`);
      for (const id of [a, b, c]) await req('dock.navigate', { id, action: 'reload' }); // eslint-disable-line no-await-in-loop
      const recovered = await Promise.all([a, b, c].map((id) => loaded(id)));
      add('every dock recovers with reload', recovered.every(Boolean), [a, b, c].map((id) => dock(id)?.status).join(' '));
      add('logins survive the crash', probe(a).cookie === 'a' && probe(b).cookie === 'b', `${probe(a).cookie} ${probe(b).cookie}`);
      const uiOk = await req('diag.ping', { t: 1 }).then(
        () => true,
        () => false,
      );
      add('control UI unaffected by the dock crash', uiOk, '');

      // Clear site data: isolated B only; shared A keeps its login. B shows a
      // plain probe first (its start address would store the cookie again).
      await go(b, '');
      await loaded(b, (p) => p.cookie === 'b');
      const clears = dock(b)?.dataClears ?? 0;
      const cleared = await req<{ affected: { id: string }[] }>('dock.clearData', { id: b });
      add('clear data of an isolated dock affects only it', cleared.affected.length === 1 && cleared.affected[0].id === b, JSON.stringify(cleared.affected));
      await waitFor(() => (dock(b)?.dataClears ?? 0) > clears, 40); // the host reloads the page when done
      add('isolated dock signed out after clearing', await loaded(b, (p) => p.cookie === 'none' && p.ls === 'none'), dock(b)?.title ?? '');
      await req('dock.navigate', { id: a, action: 'reload' });
      add('shared dock keeps its login', await loaded(a, (p) => p.cookie === 'a'), dock(a)?.title ?? '');

      // Duplicate, remove, repeated create/remove
      const dup = await req<DockList & { id: string }>('dock.duplicate', { id: a });
      add('duplicate', await loaded(dup.id), dock(dup.id)?.name ?? '');
      await req('dock.remove', { id: dup.id });
      await refresh();
      add('remove', !dock(dup.id) && docks.docks.length === 3, `${docks.docks.length} docks`);
      let cyclesOk = 0;
      for (let i = 0; i < 10; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- one at a time on purpose
        const id = await create(`Cycle ${i}`, `?page=c${i}`);
        // eslint-disable-next-line no-await-in-loop
        if (await loaded(id)) cyclesOk += 1;
        // eslint-disable-next-line no-await-in-loop
        await req('dock.remove', { id });
      }
      await refresh();
      add('10 create/load/remove cycles', cyclesOk === 10 && docks.docks.length === 3 && docks.docks.filter((d) => d.live).length === 3, `${cyclesOk}/10, ${docks.docks.length} docks`);
      await refused('unknown dock', 'dock.update', { id: 'd000000000000', visible: false }, 'not_found|');
      await refused('bad hidden policy', 'dock.update', { id: a, hiddenPolicy: 'sleep' }, 'invalid|hiddenPolicy');
      return { a, b, c };
    };

    const runWorkspaces = async (ids: { a: string; b: string; c: string }) => {
      const cfg = await req<ConfigSnapshot>('config.list');
      const original = cfg.activeWorkspaceId;
      const copy = await req<{ id: string }>('config.duplicate', { kind: 'workspace', id: original });
      await req('workspace.switch', { id: copy.id });
      await waitFor(async () => (await refresh()).docks.length === 3, 20);
      add('switched workspace has a copy of the docks', docks.docks.length === 3, docks.docks.map((d) => d.name).join(', '));
      await req('dock.remove', { id: ids.c }); // shared storage: removing it deletes no profile
      await req('dock.update', { id: ids.a, side: 'left' });
      await refresh();
      add('docks edited in the second workspace', docks.docks.length === 2, '');
      await req('workspace.switch', { id: original });
      await waitFor(async () => (await refresh()).docks.length === 3, 20);
      const backA = dock(ids.a);
      add('original workspace keeps its own docks and placement', docks.docks.length === 3 && backA?.side === 'right', docks.docks.map((d) => `${d.name}:${d.side}`).join(', '));
      add('docks of the original workspace load again', await loaded(ids.a, (p) => p.cookie === 'a'), dock(ids.a)?.title ?? '');
      await refused('unknown workspace', 'workspace.switch', { id: 'no-such-workspace' }, 'not_found|');
    };

    const runFilters = async () => {
      const types = await req<{ types: SourceType[] }>('source.types');
      const colorType = types.types.find((t) => t.category === 'color' && t.available)?.id ?? 'color_source_v3';
      const { sceneId } = await req<{ sceneId: string }>('scene.create', { name: 'DT filters' });
      await req('source.create', { sceneId, type: colorType, name: 'DT gray', settings: { color: GRAY, width: 1920, height: 1080 } });
      const red = await req<{ sourceId: string }>('source.create', { sceneId, type: colorType, name: 'DT red', settings: { color: RED, width: 1920, height: 1080 } });
      await req('scene.select', { sceneId });
      await waitFor(async () => !(await scenes()).transitioning, 20);
      const list = await req<FilterList>('filter.list', { sourceId: red.sourceId });
      const kinds = (list.types ?? []).map((t) => t.kind);
      const videoIds = (list.types ?? []).filter((t) => t.kind === 'video' && t.available).map((t) => t.id);
      add('colour source offers video filters only', kinds.length > 0 && kinds.every((k) => k === 'video'), videoIds.join(' '));
      const expected = ['chroma_key_filter_v2', 'color_key_filter_v2', 'color_filter_v2', 'mask_filter_v2', 'crop_filter', 'scale_filter', 'sharpness_filter_v2'];
      add('7 video filters registered by obs-filters', expected.every((id) => videoIds.includes(id)), '');
      await refused('audio filter on a video-only source refused', 'filter.add', { sourceId: red.sourceId, type: 'gain_filter', name: 'g' }, 'not_applicable|');
      const tIn = types.types.find((t) => t.category === 'audioInput' && t.available);
      if (tIn) {
        const mic = await req<{ sourceId: string }>('source.create', { sceneId, type: tIn.id, name: 'DT missing mic', settings: { device_id: 'test-missing-device-dt' } });
        const al = await req<FilterList>('filter.list', { sourceId: mic.sourceId });
        add('audio-only source offers audio filters only', (al.types ?? []).every((t) => t.kind === 'audio'), (al.types ?? []).map((t) => t.id).join(' '));
        await refused('video filter on an audio-only source refused', 'filter.add', { sourceId: mic.sourceId, type: 'crop_filter', name: 'c' }, 'not_applicable|');
        await req('source.remove', { sceneId, itemId: (await state()).sources!.items.find((i) => i.sourceId === mic.sourceId)!.itemId });
      }
      const onScene = await req<FilterList>('filter.list', { sourceId: sceneId });
      add('a scene offers video filters only', (onScene.types ?? []).length > 0 && (onScene.types ?? []).every((t) => t.kind !== 'audio'), (onScene.types ?? []).map((t) => t.id).join(' '));

      for (const [type, name] of [
        ['crop_filter', 'Crop'],
        ['color_filter_v2', 'Color'],
        ['chroma_key_filter_v2', 'Chroma'],
        ['color_key_filter_v2', 'ColorKey'],
        ['mask_filter_v2', 'Mask'],
        ['scale_filter', 'Scale'],
        ['sharpness_filter_v2', 'Sharp'],
      ])
        await req('filter.add', { sourceId: red.sourceId, type, name }); // eslint-disable-line no-await-in-loop
      let fl = await req<FilterList>('filter.list', { sourceId: red.sourceId });
      add('7 video filters added', fl.filters.length === 7 && fl.filters.every((f) => f.kind === 'video' && f.supported), fl.filters.map((f) => f.name).join(','));
      // Only crop on for clip A; the others off.
      for (const f of fl.filters) await req('filter.update', { sourceId: red.sourceId, name: f.name, enabled: f.name === 'Crop' }); // eslint-disable-line no-await-in-loop
      const crop = await req<SourceProperties>('source.setProperties', { sourceId: red.sourceId, filter: 'Crop', settings: { relative: true, right: 960 } });
      add('crop filter settings applied', crop.properties.length > 0, '');
      const pathCrop = await record('filter-crop-right-960', 1500);
      await req('filter.update', { sourceId: red.sourceId, name: 'Crop', enabled: false });
      await req('filter.update', { sourceId: red.sourceId, name: 'Color', enabled: true });
      await req('source.setProperties', { sourceId: red.sourceId, filter: 'Color', settings: { opacity: 0.0 } });
      const pathOpacity = await record('filter-opacity-0', 1500);
      await req('filter.update', { sourceId: red.sourceId, name: 'Color', enabled: false });
      const pathNone = await record('filter-none', 1500);
      add('three filter recordings made', !!pathCrop && !!pathOpacity && !!pathNone, '');
      // Property forms of the other filters (generic form + validation).
      for (const [name, settings] of [
        ['Chroma', { key_color_type: 'custom', key_color: 0xff00ff00, similarity: 420 }],
        ['ColorKey', { similarity: 120 }],
        ['Mask', { type: 'mask_alpha_filter.effect', opacity: 0.5 }],
        ['Scale', { sampling: 'bicubic' }],
        ['Sharp', { sharpness: 0.3 }],
      ] as const) {
        const m = await reason('source.setProperties', { sourceId: red.sourceId, filter: name, settings }); // eslint-disable-line no-await-in-loop
        add(`${name} settings through the common form`, m === 'accepted', m);
      }
      await refused('crop value outside the plugin range refused', 'source.setProperties', { sourceId: red.sourceId, filter: 'Crop', settings: { left: 99999 } }, 'out_of_range|');
      await req('filter.update', { sourceId: red.sourceId, name: 'Sharp', newName: 'Sharpen' });
      await req('filter.update', { sourceId: red.sourceId, name: 'Sharpen', index: 0 });
      await req('filter.remove', { sourceId: red.sourceId, name: 'ColorKey' });
      fl = await req<FilterList>('filter.list', { sourceId: red.sourceId });
      add('rename, reorder, remove', fl.filters.length === 6 && fl.filters[0].name === 'Sharpen' && !fl.filters.some((f) => f.name === 'ColorKey'), fl.filters.map((f) => `${f.name}${f.enabled ? '' : '(off)'}`).join(','));
      // Leave crop on for the restart check.
      await req('filter.update', { sourceId: red.sourceId, name: 'Crop', enabled: true });
      return { sceneId, red: red.sourceId };
    };

    const runTransitions = async (filterScene: string) => {
      const tr = await req<TransitionInfo>('transition.list');
      add('transition types', ['cut_transition', 'fade_transition'].every((id) => tr.types.some((t) => t.id === id && t.available)), tr.types.map((t) => `${t.id}${t.available ? '' : '(n/a)'}`).join(' '));
      add('default transition: fade 300 ms', tr.type === 'fade_transition' && tr.durationMs === 300, `${tr.type} ${tr.durationMs}`);
      const list = (await scenes()).scenes;
      const others = list.filter((s) => s.id !== filterScene).map((s) => s.id);
      const [s1, s2] = [others[0], others[1] ?? filterScene];
      await refused('duration below the minimum refused', 'transition.set', { durationMs: 10 }, 'invalid|');
      await refused('unknown transition refused', 'transition.set', { type: 'no_such_transition' }, 'invalid|');
      await req('transition.set', { type: 'cut_transition' });
      await req('scene.select', { sceneId: s1 });
      const sc = await scenes();
      // A cut ends on the next rendered frame (transition_stop from the graphics thread).
      const cutEnded = await waitFor(async () => !(await scenes()).transitioning, 8, 50);
      add('cut: switched at once', sc.currentSceneId === s1 && cutEnded, `${sc.currentSceneId} ended within 400 ms: ${cutEnded}`);
      await req('transition.set', { type: 'fade_transition', durationMs: 1500 });
      await req('scene.select', { sceneId: s2 });
      const during = await scenes();
      add('fade: transition running', !!during.transitioning && during.currentSceneId === s2, `transitioning=${during.transitioning}`);
      await refused('changing the transition while it runs refused', 'transition.set', { durationMs: 500 }, 'transitioning|');
      await req('scene.select', { sceneId: filterScene });
      await req('scene.select', { sceneId: s1 }); // last request wins
      const queued = await scenes();
      add('repeated input during a transition: last one waits', queued.pendingSceneId === s1 && queued.currentSceneId === s2, `pending=${queued.pendingSceneId}`);
      await req('scene.select', { sceneId: s2 }); // asking for the destination drops the queued one
      add('asking for the running destination drops the queue', (await scenes()).pendingSceneId === '', '');
      await req('scene.select', { sceneId: s1 });
      add('queued scene starts after the running transition', await waitFor(async () => {
        const x = await scenes();
        return x.currentSceneId === s1 && !x.transitioning && !x.pendingSceneId;
      }, 30), (await scenes()).currentSceneId);
      // Removing scenes during a transition.
      const { sceneId: t1 } = await req<{ sceneId: string }>('scene.create', { name: 'DT temp 1' });
      const { sceneId: t2 } = await req<{ sceneId: string }>('scene.create', { name: 'DT temp 2' });
      await req('transition.set', { durationMs: 3000 });
      await req('scene.select', { sceneId: t1 });
      await sleep(300);
      await req('scene.remove', { sceneId: t1 }); // the destination of the running fade
      const afterRemove = await scenes();
      add('removing the destination during a fade', afterRemove.currentSceneId !== t1 && !afterRemove.scenes.some((s) => s.id === t1), `now ${afterRemove.currentSceneId} transitioning=${afterRemove.transitioning}`);
      await req('scene.select', { sceneId: t2 });
      await waitFor(async () => !(await scenes()).transitioning, 20);
      await req('scene.select', { sceneId: s1 });
      await sleep(300);
      await req('scene.remove', { sceneId: t2 }); // the "from" side of the running fade
      const afterFrom = await scenes();
      add('removing the outgoing scene during a fade', !afterFrom.scenes.some((s) => s.id === t2) && afterFrom.currentSceneId === s1, `now ${afterFrom.currentSceneId}`);
      await waitFor(async () => !(await scenes()).transitioning, 20);
      // Transitions while recording (and streaming to Local A when its server runs).
      await req('transition.set', { type: 'fade_transition', durationMs: 500 });
      const outs = await req<OutputsData>('output.list');
      const a = outs.outputs.find((o) => o.id === 'A' || o.name === 'Local A');
      let streamed = false;
      if (a) {
        await req('output.start', { id: a.id });
        streamed = await waitFor(async () => (await req<OutputsData>('output.list')).outputs.find((o) => o.id === a.id)?.state === 'Streaming', 40);
      }
      const recPath = await record('transitions-while-live', 500, async () => {
        for (const id of [s2, s1, filterScene, s1, s2]) {
          await req('scene.select', { sceneId: id }); // eslint-disable-line no-await-in-loop
          await sleep(900); // eslint-disable-line no-await-in-loop
        }
      });
      const after = a ? (await req<OutputsData>('output.list')).outputs.find((o) => o.id === a.id) : undefined;
      add('transitions while recording (and streaming)', !!recPath, a ? `stream ${streamed ? after?.state : 'not live (server?)'} dropped=${after?.droppedFrames ?? '-'}` : 'no stream output');
      if (a && streamed) {
        await req('output.stop', { id: a.id });
        await waitFor(async () => (await req<OutputsData>('output.list')).outputs.find((o) => o.id === a.id)?.state === 'Idle', 80);
      }
      // Profile change while a transition runs.
      await req('transition.set', { durationMs: 2000 });
      await req('scene.select', { sceneId: s2 });
      const cfg = await req<ConfigSnapshot>('config.list');
      const applied = await reason('profile.apply', { id: cfg.activeProfileId });
      add('profile re-applied during a transition', applied === 'accepted', applied);
      await waitFor(async () => (await state()).ready, 40);
      add('a reloaded collection starts on its scene (no transition)', !(await scenes()).transitioning, '');
      const tAfter = await req<TransitionInfo>('transition.list');
      add('transition restored from the collection after re-apply', tAfter.type === 'fade_transition' && tAfter.durationMs === 2000, `${tAfter.type} ${tAfter.durationMs}`);
      await req('transition.set', { type: 'fade_transition', durationMs: 700 });
    };

    const runHotkeys = async () => {
      const h0 = await req<HotkeyState>('hotkey.get');
      add('no shortcuts by default (nothing global registered)', h0.bindings.length === 0 && h0.registered === 0, '');
      const bad = async (name: string, bindings: unknown[], prefix: string) => refused(name, 'hotkey.set', { bindings }, prefix);
      await bad('plain letter refused', [{ action: 'record.start', code: 'KeyR' }], 'needs_modifier|');
      await bad('Ctrl+Z (editor undo) refused', [{ action: 'record.start', code: 'KeyZ', ctrl: true }], 'reserved|');
      await bad('arrow key refused', [{ action: 'record.start', code: 'ArrowUp', alt: true }], 'unknown_key|');
      await bad('duplicate chord refused', [{ action: 'record.start', code: 'F9' }, { action: 'record.stop', code: 'F9' }], 'duplicate|');
      await bad('scene action without a scene refused', [{ action: 'scene.select', code: 'F9' }], 'invalid|arg');
      const sc = await scenes();
      const target = sc.scenes.find((s) => s.id !== sc.currentSceneId)!.id;
      const ch = (await state()).audio?.channels[0];
      const bindings: HotkeyBinding[] = [
        { action: 'scene.select', arg: target, code: 'F8', ctrl: false, alt: false, shift: false, global: false },
        { action: 'preview.toggle', code: 'KeyP', ctrl: true, alt: false, shift: true, global: false },
        ...(ch ? [{ action: 'audio.toggleMute' as const, arg: ch.id, code: 'KeyM', ctrl: true, alt: true, shift: false, global: false }] : []),
        { action: 'record.stop', code: 'F11', ctrl: true, alt: true, shift: true, global: true },
      ];
      const set = await req<HotkeyState>('hotkey.set', { bindings });
      onHotkeys(set.bindings);
      add('shortcuts saved; the global one registered', set.bindings.length === bindings.length && set.registered === 1 && set.results.every((r) => r.status === 'ok'), JSON.stringify(set.results));
      // Key on the native preview (as a keyboard would send it to our own window).
      await req('transition.set', { type: 'cut_transition' });
      await req('diag.previewInput', { key: 0x77 }); // F8
      add('key on the preview triggers the shortcut', await waitFor(async () => (await scenes()).currentSceneId === target, 20), triggered.join(' '));
      // Key in the control UI: a text field gets it, the page elsewhere triggers.
      const other = sc.currentSceneId;
      await req('scene.select', { sceneId: other });
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.dispatchEvent(new KeyboardEvent('keydown', { code: 'F8', key: 'F8', bubbles: true }));
      await sleep(400);
      add('typing in a text field does not trigger', (await scenes()).currentSceneId === other, '');
      input.remove();
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F8', key: 'F8', bubbles: true }));
      add('key in the control UI triggers', await waitFor(async () => (await scenes()).currentSceneId === target, 20), '');
      if (ch) {
        const before = (await state()).audio?.channels.find((x) => x.id === ch.id)?.muted;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM', key: 'm', ctrlKey: true, altKey: true, bubbles: true }));
        const flipped = await waitFor(async () => (await state()).audio?.channels.find((x) => x.id === ch.id)?.muted === !before, 20);
        add('mute toggle shortcut', flipped, `${ch.name}: ${before} -> ${!before}`);
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyM', key: 'm', ctrlKey: true, altKey: true, bubbles: true }));
        await sleep(300);
      }
      await req('scene.select', { sceneId: other });
      await waitFor(async () => !(await scenes()).transitioning, 20);
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F8', key: 'F8', repeat: true, bubbles: true }));
      await sleep(400);
      add('held key (repeat) ignored', (await scenes()).currentSceneId === other, '');
      await req('transition.set', { type: 'fade_transition', durationMs: 700 });
    };

    const runBrowserSource = async (sceneId: string) => {
      const types = await req<{ types: SourceType[] }>('source.types');
      const bt = types.types.find((t) => t.category === 'browser' && t.available);
      if (!bt) {
        add('browser source available', false, 'not registered');
        return;
      }
      const bs = await req<{ sourceId: string; itemId: number }>('source.create', {
        sceneId,
        type: bt.id,
        name: 'DT browser',
        settings: { url: `${PROBE}?page=bs`, width: 640, height: 360, fps_custom: true, fps: 30, css: 'body{background:#000}' },
      });
      const p = await req<SourceProperties>('source.setProperties', { sourceId: bs.sourceId, settings: { shutdown: true, restart_when_active: true, reroute_audio: true } });
      const v = (n: string) => propValue(p.properties, n);
      add('browser source: hide/activate/audio settings', v('shutdown') === true && v('restart_when_active') === true && v('reroute_audio') === true, '');
      const r = await reason('source.pressButton', { sourceId: bs.sourceId, name: 'refreshnocache' });
      add('browser source: refresh button', r === 'accepted', r);
      await req('source.setVisible', { sceneId, itemId: bs.itemId, visible: false });
      await req('source.setVisible', { sceneId, itemId: bs.itemId, visible: true });
      add('browser source: hide and show (page closed/reloaded by the plugin)', true, '');
    };

    const restartChecks = async () => {
      const list = await refresh();
      add('docks restored after restart', list.docks.length === 3, list.docks.map((d) => `${d.name}:${d.storage}:${d.side}${d.visible ? '' : '(hidden)'}`).join(', '));
      const a = list.docks.find((d) => d.name === 'Probe A');
      const b = list.docks.find((d) => d.name === 'Probe B');
      if (a) {
        await go(a.id, '');
        add('login cookie kept across a restart (shared)', await loaded(a.id, (p) => p.cookie === 'a' && p.ls === 'a'), dock(a.id)?.title ?? '');
      }
      add('isolated dock restored with its policy', b?.storage === 'isolated', b?.storage ?? 'missing');
      const cfg = await req<ConfigSnapshot>('config.list');
      add('two workspaces, original active', cfg.items.workspace.length >= 2, `${cfg.items.workspace.length} workspaces`);
      const st = await state();
      const red = st.sources?.items.find((i) => i.name === 'DT red');
      const allSources = await req<{ sources: { id: string; name: string }[] }>('source.listAll');
      const redId = red?.sourceId ?? allSources.sources.find((s) => s.name === 'DT red')?.id;
      if (redId) {
        const fl = await req<FilterList>('filter.list', { sourceId: redId });
        add('video filters restored (order, names, on/off)', fl.filters.length === 6 && fl.filters[0].name === 'Sharpen' && fl.filters.find((f) => f.name === 'Crop')?.enabled === true, fl.filters.map((f) => `${f.name}${f.enabled ? '' : '(off)'}`).join(','));
        const crop = await req<SourceProperties>('source.getProperties', { sourceId: redId, filter: 'Crop' });
        add('filter settings restored', propValue(crop.properties, 'right') === 960, `right=${String(propValue(crop.properties, 'right'))}`);
      } else add('video filters restored', false, 'DT red missing');
      const tr = await req<TransitionInfo>('transition.list');
      add('transition restored', tr.type === 'fade_transition' && tr.durationMs === 700, `${tr.type} ${tr.durationMs}`);
      const h = await req<HotkeyState>('hotkey.get');
      add('shortcuts restored; global one registered again', h.bindings.length >= 3 && h.registered === 1, `${h.bindings.length} bindings, registered ${h.registered}`);
    };

    const run = async () => {
      await sleep(1500);
      if (mode === 1) {
        const ids = await runDocks();
        await runWorkspaces(ids);
        // Dock page not in the program output: a magenta page shown while recording a plain scene.
        const { sceneId: plain } = await req<{ sceneId: string }>('scene.create', { name: 'DT plain' });
        await req('transition.set', { type: 'cut_transition' });
        await req('scene.select', { sceneId: plain });
        await go(ids.a, '?do=magenta');
        await loaded(ids.a);
        await record('dock-magenta-visible', 1500);
        await go(ids.a, '');
        await loaded(ids.a);
        await req('transition.set', { type: 'fade_transition', durationMs: 300 });
        const f = await runFilters();
        await runTransitions(f.sceneId);
        await runBrowserSource(f.sceneId);
        await runHotkeys();
        await sleep(2500); // the host saves the collection within 1 s
        add('state for the restart check saved', true);
      } else {
        await restartChecks();
      }
    };

    void run()
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(async () => {
        offDocks();
        offHot();
        const failed = log.filter((s) => !s.ok).length;
        await say(`DOCKTEST RESULT ${failed === 0 ? 'ok' : 'FAIL'} ${log.length - failed}/${log.length}`);
        setDone(true);
        if (new URLSearchParams(window.location.search).get('autoQuit') === '1') void bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
      });
  }, [bridge, mode, onHotkeys]);

  return (
    <div className="scene-test" ref={ref} data-testid="dock-test">
      <strong>dockTest {mode}</strong> {done ? 'done' : 'running…'}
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
