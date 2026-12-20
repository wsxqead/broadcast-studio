import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import type { ConfigSnapshot, WorkspaceData } from '../protocol/types';

/**
 * Diagnostics only (dev server, ?p15Test=1..5): Phase 15 docking workspace through the real host and UI.
 * 1: docking operations (resize + minimum size, drag/dock, tabs, preview move, hide/show, lock, reset),
 *    detached panel windows (open, follow state/theme, off-screen recovery, dock back), layout changes while
 *    LIVE on the three LOCAL test servers, detached window closed while live, workspaces (create, duplicate, switch)
 * 2: restart of 1: layout, hidden panels and the detached window are restored; reset closes the window
 * 3: saves a layout whose detached window is on no monitor (x=-20000)
 * 4: restart of 3: the window comes back on a monitor and the corrected position is saved; then saves a damaged layout
 * 5: restart of 4: damaged layout -> default layout + notice
 * Panel windows write "PANELWIN ..." lines to the host log (PanelProbe); the shell runner greps them.
 * "P15SHOT <name>" lines tell tests/harness/desktop/shot.py when to capture OUR windows.
 * Never touches a camera, a microphone, a screen source or a real platform. Not translated (test tool).
 */
type Step = { name: string; ok: boolean; detail: string };
let started = false;

interface PanelList {
  panels: { panel: string; x: number; y: number; width: number; height: number }[];
}

export function P15Test({ mode }: { mode: number }) {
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
      void say(`P15TEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail.slice(0, 220)}` : ''}`);
    };
    const req = <T,>(cmd: Parameters<typeof bridge.request>[0], params: Record<string, unknown> = {}) => bridge.request<T>(cmd, params, 30000);
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const q = (sel: string) => document.querySelector<HTMLElement>(sel);
    const qa = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
    const rect = (sel: string) => q(sel)?.getBoundingClientRect() ?? null;
    const text = (el: Element | null) => el?.textContent ?? '';
    const waitUntil = async (fn: () => boolean | Promise<boolean>, tries = 60, gap = 150) => {
      for (let i = 0; i < tries; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        if (await fn()) return true;
        // eslint-disable-next-line no-await-in-loop
        await sleep(gap);
      }
      return false;
    };
    const shot = async (name: string) => {
      await say(`P15SHOT ${name}`);
      await sleep(1700);
    };
    const panelList = async () => (await req<PanelList>('panel.list')).panels;
    const savedLayout = async () => {
      const w = await req<WorkspaceData>('workspace.get');
      try {
        return JSON.parse(w.dockLayout ?? 'null') as { root: unknown; hidden: string[]; floats: { panel: string; x: number; y: number; width: number; height: number }[]; locked: boolean } | null;
      } catch {
        return null;
      }
    };
    const menuItem = (label: string) => qa('[role="menuitem"], [role="menuitemradio"]').find((e) => text(e).trim() === label);
    const openTopMenu = (label: string) => {
      const b = qa('.topbar__menus .ui-menu__trigger').find((e) => text(e).includes(label));
      b?.click();
      return !!b;
    };
    const viewAction = async (label: string) => {
      openTopMenu('보기');
      await sleep(250);
      const it = menuItem(label);
      const enabled = !!it && !(it as HTMLButtonElement).disabled;
      it?.click();
      await sleep(350);
      return enabled;
    };
    const groupMenu = async (panel: string, label: string) => {
      const trig = q(`[data-testid="group-${panel}"] .dock-group__head .ui-menu__trigger`);
      trig?.click();
      await sleep(250);
      const it = menuItem(label);
      const enabled = !!it && !(it as HTMLButtonElement).disabled;
      it?.click();
      await sleep(350);
      return enabled;
    };
    const r = (panel: string) => rect(`[data-testid="group-${panel}"]`);
    const tabIn = (panel: string) => q(`[data-testid="tab-${panel}"]`);
    // Synthetic pointer drag of a tab (no real mouse). Positions are viewport CSS px.
    const drag = async (panel: string, x: number, y: number, hold?: () => Promise<void>) => {
      const el = tabIn(panel);
      if (!el) return false;
      const b = el.getBoundingClientRect();
      const sx = b.left + b.width / 2;
      const sy = b.top + b.height / 2;
      const fire = (type: string, cx: number, cy: number) =>
        el.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: cx, clientY: cy, pointerId: 7, button: 0, buttons: type === 'pointerup' ? 0 : 1, isPrimary: true, pointerType: 'mouse' }));
      fire('pointerdown', sx, sy);
      for (let i = 1; i <= 5; i += 1) {
        fire('pointermove', sx + ((x - sx) * i) / 5, sy + ((y - sy) * i) / 5);
        // eslint-disable-next-line no-await-in-loop
        await sleep(40);
      }
      await sleep(120);
      if (hold) await hold();
      fire('pointerup', x, y);
      await sleep(500);
      return true;
    };
    const press = async (get: () => Element | undefined, k: string, n: number) => {
      for (let i = 0; i < n; i += 1) {
        get()?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        // eslint-disable-next-line no-await-in-loop
        await sleep(60);
      }
    };
    const bottomSplitters = () => [...(q('[data-testid="group-scenes"]')?.closest('.dock-split')?.children ?? [])].filter((e) => e.classList.contains('dock-splitter'));
    const inRow = (...ps: string[]) => {
      const rs = ps.map(r);
      return rs.every((x, i) => !!x && (i === 0 || x.left >= (rs[i - 1]?.right ?? 0) - 1) && Math.abs(x.top - (rs[0]?.top ?? 0)) < 3);
    };
    const noPageOverflow = () => document.documentElement.scrollWidth <= window.innerWidth + 1 && document.documentElement.scrollHeight <= window.innerHeight + 1;
    const streamingTiles = () => qa('[data-testid="channel-tile"][data-state="Streaming"]').length;
    const checkPreview = async (tag: string) => {
      // The native preview window must sit exactly on the HTML slot (CSS px * scale).
      await sleep(500);
      const b = await req<{ previewWidth: number; previewHeight: number; scale: number }>('diag.checkBoxes');
      const slot = rect('[data-testid="preview-slot"]');
      const ok = !!slot && Math.abs(b.previewWidth - slot.width * b.scale) <= 3 && Math.abs(b.previewHeight - slot.height * b.scale) <= 3;
      add(`${tag}: native preview matches its slot`, ok, `native ${b.previewWidth}x${b.previewHeight} slot ${slot?.width}x${slot?.height} scale ${b.scale}`);
    };

    // ---------------------------------------------------------------- scenario 1
    const scenario1 = async () => {
      const cfg0 = await req<ConfigSnapshot>('config.list');
      const profileIds = cfg0.items.profile.map((p) => p.id).join(',');
      await sleep(800);
      add('default arrangement: rail | preview over scenes|sources|mixer|controls', inRow('scenes', 'sources', 'mixer', 'controls') && !!r('channels') && (r('channels')?.right ?? 9e9) <= (r('preview')?.left ?? 0) + 1 && (r('preview')?.bottom ?? 9e9) <= (r('scenes')?.top ?? 0) + 1);
      add('every panel body is rendered once', ['.area-scenes', '.area-sources', '.area-mixer', '.area-controls', '.area-preview'].every((s) => qa(s).length === 1) && qa('[data-testid="channel-rail"]').length === 1);
      add('no page-level overflow', noPageOverflow());
      await checkPreview('default');
      await shot('main-default');

      // resize + minimum size
      const seps = bottomSplitters();
      add('three splitters in the bottom row', seps.length === 3, `n=${seps.length}`);
      const w0 = r('scenes')?.width ?? 0;
      await press(() => bottomSplitters()[0], 'ArrowRight', 5);
      await sleep(250);
      const w1 = r('scenes')?.width ?? 0;
      add('splitter widens the scenes panel', w1 > w0 + 50, `${w0} -> ${w1}`);
      await press(() => bottomSplitters()[0], 'ArrowLeft', 40);
      await sleep(250);
      add('scenes panel cannot go below its minimum width', (r('scenes')?.width ?? 0) >= 139, `${r('scenes')?.width}`);
      await press(() => bottomSplitters()[0], 'ArrowRight', 80);
      await sleep(250);
      add('sources panel cannot go below its minimum width', (r('sources')?.width ?? 0) >= 139, `${r('sources')?.width}`);
      const dockH0 = r('scenes')?.height ?? 0;
      const colSplit = q('[data-testid="group-preview"]')?.closest('.dock-cell')?.nextElementSibling;
      await press(() => colSplit ?? undefined, 'ArrowUp', 6);
      await sleep(250);
      add('bottom row gets taller with the vertical splitter', (r('scenes')?.height ?? 0) > dockH0 + 40, `${dockH0} -> ${r('scenes')?.height}`);
      await press(() => colSplit ?? undefined, 'ArrowDown', 40);
      await sleep(250);
      add('preview keeps its minimum height', (r('preview')?.height ?? 0) >= 205, `${r('preview')?.height}`); // 180 + header
      colSplit?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      for (const s of bottomSplitters()) s.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await sleep(300);

      // drag: mixer to the left of sources (inside the row)
      const src = r('sources');
      await drag('mixer', (src?.left ?? 0) + 10, (src?.top ?? 0) + (src?.height ?? 0) / 2);
      add('dragging a tab to the left side of a group docks it there', inRow('scenes', 'mixer', 'sources', 'controls'), `scenes ${r('scenes')?.left} mixer ${r('mixer')?.left} sources ${r('sources')?.left}`);
      add('every panel still exactly once after the move', qa('[data-testid^="tab-"]').length === 6);

      // tabs: controls onto the middle of scenes
      const sc = r('scenes');
      await drag('controls', (sc?.left ?? 0) + (sc?.width ?? 0) / 2, (sc?.top ?? 0) + (sc?.height ?? 0) / 2);
      const grp = q('[data-testid="tab-controls"]')?.closest('.dock-group');
      add('dropping on the middle makes tabs', !!grp && grp.querySelectorAll('.dock-tab').length === 2 && grp === q('[data-testid="tab-scenes"]')?.closest('.dock-group'), grp?.getAttribute('data-panels') ?? '');
      add('only the active tab renders', qa('.area-controls').length === 1 && qa('.area-scenes').length === 0, `controls=${qa('.area-controls').length} scenes=${qa('.area-scenes').length}`);
      tabIn('scenes')?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 5, clientY: 5, pointerId: 8, button: 0 }));
      tabIn('scenes')?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 5, clientY: 5, pointerId: 8, button: 0 }));
      await sleep(300);
      add('a click on a tab activates it', qa('.area-scenes').length === 1 && qa('.area-controls').length === 0);
      await shot('tabs');

      // preview: move it, native window follows; hidden while dragging
      const mx = r('mixer');
      let hiddenWhileDragging = false;
      await drag('preview', (mx?.left ?? 0) + (mx?.width ?? 0) / 2, (mx?.top ?? 0) + (mx?.height ?? 0) - 12, async () => {
        hiddenWhileDragging = text(q('.preview__placeholder')).includes('잠시 가립니다') && !!q('[data-testid="dock-drop"]');
      });
      add('while a panel is dragged the preview is hidden and a drop marker shows', hiddenWhileDragging);
      add('preview moved under the mixer', (r('preview')?.top ?? 0) >= (r('mixer')?.bottom ?? 9e9) - 2 || (r('preview')?.top ?? 0) > (r('mixer')?.top ?? 0), `preview.top=${r('preview')?.top} mixer.bottom=${r('mixer')?.bottom}`);
      add('preview still shows (not hidden after the drop)', !q('.preview__placeholder') || text(q('.preview__placeholder')) === '');
      await checkPreview('moved');
      await shot('preview-moved');

      // root edge: sources to the far left
      const root = rect('[data-testid="dock-root"]');
      await drag('sources', (root?.left ?? 0) + 6, (root?.top ?? 0) + (root?.height ?? 0) / 2);
      add('dropping on the workspace edge makes an outer column', (r('sources')?.left ?? 9e9) < (r('channels')?.left ?? 0), `sources ${r('sources')?.left} channels ${r('channels')?.left}`);
      add('no page-level overflow after moves', noPageOverflow());
      await checkPreview('edge');

      // hide / show through the View menu
      const okHide = await viewAction('소스');
      add('View menu hides a panel', okHide && qa('.area-sources').length === 0 && !tabIn('sources'));
      add('hidden state is shown in the menu', (openTopMenu('보기'), await sleep(250), menuItem('소스')?.getAttribute('aria-checked') === 'false'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await sleep(200);
      const okShow = await viewAction('소스');
      add('View menu shows it again', okShow && qa('.area-sources').length === 1 && !!tabIn('sources'));
      await sleep(900);
      const saved1 = await savedLayout();
      add('the layout is saved in the workspace (dockLayout)', !!saved1 && saved1.hidden.includes('docks'), JSON.stringify(saved1)?.slice(0, 120));

      // lock
      add('lock: View menu locks the workspace', (await viewAction('작업 공간 잠금')) && !!q('[data-testid="dock-root"][data-locked="1"]'));
      await sleep(800); // the save of the lock flag is debounced
      const before = JSON.stringify(await savedLayout());
      const ctr = r('controls');
      await drag('mixer', (ctr?.left ?? 0) + 8, (ctr?.top ?? 0) + (ctr?.height ?? 0) / 2);
      add('lock: dragging does nothing', q('[data-testid="dock-drop"]') === null && (await (async () => { await sleep(700); return JSON.stringify(await savedLayout()) === before; })()));
      add('lock: no splitters', qa('.dock-splitter').length === 0, `n=${qa('.dock-splitter').length}`);
      openTopMenu('보기');
      await sleep(250);
      add('lock: panel items are disabled', (menuItem('장면') as HTMLButtonElement | undefined)?.disabled === true && (menuItem('기본 배치로 초기화') as HTMLButtonElement | undefined)?.disabled === true);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await sleep(200);
      add('lock: unlock again', (await viewAction('작업 공간 잠금 해제')) && !q('[data-testid="dock-root"][data-locked="1"]'));

      // reset to the default
      add('reset to the default layout', (await viewAction('기본 배치로 초기화')) && inRow('scenes', 'sources', 'mixer', 'controls') && !!r('channels') && (r('preview')?.bottom ?? 9e9) <= (r('scenes')?.top ?? 0) + 1);
      await checkPreview('reset');

      // ---- detached windows
      const okDet1 = await groupMenu('scenes', '별도 창으로 분리');
      const okDet2 = await groupMenu('controls', '별도 창으로 분리');
      await sleep(600);
      const pl = await panelList();
      add('two panels detached into their own windows', okDet1 && okDet2 && pl.length === 2 && pl.some((p) => p.panel === 'scenes') && pl.some((p) => p.panel === 'controls'), JSON.stringify(pl.map((p) => p.panel)));
      add('detached panels left the main window', qa('.area-scenes').length === 0 && qa('.area-controls').length === 0 && !tabIn('scenes'));
      add('the remaining panels still fit', inRow('sources', 'mixer') && noPageOverflow());
      await checkPreview('detached');
      add('detached panel is a floating entry of the layout', ((await sleep(700), await savedLayout())?.floats.length ?? 0) === 2);
      await sleep(2500); // the windows load their UI
      await shot('detached');
      // state follows: scene selection and light theme
      const scenes = await req<{ scenes: { id: string; name: string }[]; currentSceneId: string }>('scene.list');
      const other = scenes.scenes.find((s) => s.id !== scenes.currentSceneId);
      if (other) await req('scene.select', { sceneId: other.id });
      await sleep(1200);
      q('[data-testid="tool-theme"]')?.click();
      await sleep(1800);
      add('theme changed in the main window (windows follow, see PANELWIN theme=light)', document.documentElement.dataset.theme === 'light');
      await shot('detached-light');
      q('[data-testid="tool-theme"]')?.click();
      await sleep(1200);
      await say(`P15NOTE scene-selected=${other?.id ?? 'none'}`);

      // off-screen recovery
      const rec = await req<{ x: number; y: number; width: number; height: number }>('panel.open', { panel: 'scenes', x: -20000, y: -20000, width: 360, height: 420 });
      add('a window position on no monitor is moved back onto a monitor', rec.x > -5000 && rec.y > -5000 && rec.width >= 240, JSON.stringify(rec));

      // live: layout changes while broadcasting
      await req('output.startAll'); // the controls panel is in its own window now: the same host command its button sends
      const live = await waitUntil(() => streamingTiles() === 3, 80, 500);
      add('three channels live on the local servers', live, `tiles=${streamingTiles()}`);
      const m1 = r('mixer');
      await drag('sources', (m1?.left ?? 0) + (m1?.width ?? 0) / 2, (m1?.top ?? 0) + (m1?.height ?? 0) / 2);
      await viewAction('오디오 믹서');
      await viewAction('오디오 믹서');
      await press(() => bottomSplitters()[0], 'ArrowRight', 3);
      await sleep(600);
      add('layout changes while live keep every channel streaming', streamingTiles() === 3, `tiles=${streamingTiles()}`);
      await checkPreview('live');
      await shot('live');
      await sleep(1500);
      // a detached window is closed while live: the broadcast goes on
      await req('panel.dock', { panel: 'controls' });
      const back = await waitUntil(() => qa('.area-controls').length === 1, 40, 150);
      add('closing a panel window docks the panel back', back && (await panelList()).every((p) => p.panel !== 'controls'));
      await sleep(600);
      add('...and the broadcast keeps running', streamingTiles() === 3, `tiles=${streamingTiles()}`);
      const outs = await req<{ outputs: { state: string }[] }>('output.list');
      add('engine outputs unchanged (host view)', outs.outputs.filter((o) => o.state === 'Streaming').length === 3);
      await req('panel.dock', { panel: 'scenes' });
      await waitUntil(() => qa('.area-scenes').length === 1, 40, 150);
      await sleep(800);
      await req('output.stopAll');
      const idle = await waitUntil(() => qa('[data-testid="channel-tile"]').every((t) => t.getAttribute('data-state') === 'Idle'), 120, 500);
      add('stop all: every channel idle again', idle);

      // workspaces
      const created = await req<{ id: string }>('config.create', { kind: 'workspace', data: { name: 'P15 보조' } });
      await sleep(500);
      add('workspace created', !!created.id);
      await viewAction('작업 공간: P15 보조');
      await sleep(900);
      add('new workspace starts with the default layout', inRow('scenes', 'sources', 'mixer', 'controls'));
      await viewAction('소스');
      await sleep(900);
      const sub = await savedLayout();
      add('changes are saved into the new workspace only', !!sub && sub.hidden.includes('sources'));
      const dup = await req<{ id: string }>('config.duplicate', { kind: 'workspace', id: created.id, data: { name: 'P15 복제' } });
      const cfgD = await req<ConfigSnapshot>('config.list');
      const dupDoc = cfgD.items.workspace.find((w) => w.id === dup.id) as unknown as { dockLayout?: string } | undefined;
      add('duplicate copies the layout', !!dupDoc?.dockLayout && dupDoc.dockLayout.includes('"sources"'));
      await req('config.rename', { kind: 'workspace', id: dup.id, name: 'P15 이름변경' });
      const firstWs = cfgD.items.workspace.find((w) => w.id !== created.id && w.id !== dup.id);
      if (firstWs) await viewAction(`작업 공간: ${firstWs.name}`);
      await sleep(900);
      add('switching back restores the first workspace layout (sources are back as a tab of the mixer, not hidden)', !!tabIn('sources') && !!tabIn('mixer') && tabIn('sources')?.closest('.dock-group') === tabIn('mixer')?.closest('.dock-group'));
      await req('config.delete', { kind: 'workspace', id: created.id });
      await req('config.delete', { kind: 'workspace', id: dup.id });
      const cfgE = await req<ConfigSnapshot>('config.list');
      add('test workspaces deleted, profiles untouched', cfgE.items.workspace.length === cfg0.items.workspace.length && cfgE.items.profile.map((p) => p.id).join(',') === profileIds);
      const prof = cfgE.items.profile[0] as unknown as Record<string, unknown>;
      add('workspace data is not in the profile document', !('dockLayout' in prof));

      // leave a custom layout + one detached window for the restart check
      await viewAction('오디오 믹서'); // hide mixer
      await groupMenu('sources', '별도 창으로 분리');
      await sleep(1000);
      const fin = await savedLayout();
      add('custom layout saved before the restart', !!fin && fin.hidden.includes('mixer') && fin.floats.length === 1 && fin.floats[0].panel === 'sources', JSON.stringify(fin?.floats));
      await sleep(2500);
      await say('P15NOTE end-of-scenario-1 (windows still open on purpose: shutdown with a detached window)');
    };

    // ---------------------------------------------------------------- scenario 2
    const scenario2 = async () => {
      await sleep(1500);
      const ok = await waitUntil(async () => (await panelList()).some((p) => p.panel === 'sources'), 60, 200);
      add('restart: the detached window is back', ok);
      add('restart: hidden mixer stays hidden, detached sources not in the main window', qa('.area-mixer').length === 0 && qa('.area-sources').length === 0 && !tabIn('mixer'));
      add('restart: other panels are in place', !!r('scenes') && !!r('controls') && !!r('channels') && !!r('preview'));
      await checkPreview('restart');
      await sleep(2500);
      await shot('restored');
      const okShow = await viewAction('오디오 믹서');
      add('restart: hidden panel can be shown again', okShow && qa('.area-mixer').length === 1);
      add('reset closes the panel window and restores the default', (await viewAction('기본 배치로 초기화')) && inRow('scenes', 'sources', 'mixer', 'controls'));
      await waitUntil(async () => (await panelList()).length === 0, 40, 150);
      add('reset: no panel window left', (await panelList()).length === 0);
      await sleep(900);
      const s = await savedLayout();
      add('reset is saved', !!s && s.floats.length === 0 && s.hidden.length === 1 && s.hidden[0] === 'docks');
      const lang = document.documentElement.lang;
      add('language unchanged', lang === 'ko');

      // browser docks live in their own panel: adding a dock brings the panel into view (local test page only)
      const made = await req<{ id: string }>('dock.create', { name: 'P15 독', url: 'http://localhost:5173/test-pages/dock-probe.html' });
      const shown = await waitUntil(() => !!tabIn('docks') && (rect('[data-testid="dock-' + made.id + '"] .dock__page')?.height ?? 0) > 60, 60, 200);
      const pageR = rect('[data-testid="dock-' + made.id + '"] .dock__page');
      add('adding a browser dock shows the dock panel with a usable page area', shown && (pageR?.width ?? 0) > 100, `${pageR?.width}x${pageR?.height}`);
      await sleep(2500);
      await shot('dock-panel');
      const ds = await req<{ docks: { id: string; status: string }[] }>('dock.list');
      add('the dock page loads inside the panel', ds.docks.find((d) => d.id === made.id)?.status === 'loaded', ds.docks.find((d) => d.id === made.id)?.status ?? '');
      await req('dock.remove', { id: made.id });
      await sleep(600);
      add('removed dock leaves the panel empty (no stray native window)', qa('.dock__page').length === 0);
    };

    // ---------------------------------------------------------------- scenario 3
    const scenario3 = async () => {
      await sleep(800);
      const cur = await savedLayout();
      const layout = {
        v: 1,
        root: cur?.root,
        hidden: ['docks', 'scenes'],
        floats: [{ panel: 'mixer', x: -20000, y: -20000, width: 380, height: 400 }],
        locked: false,
        homes: {},
      };
      // mixer is in the tree of the default layout; the saved layout must not hold it twice: rebuild without it
      const strip = (n: { t: string; panels?: string[]; active?: string; children?: unknown[]; sizes?: number[] } | null | undefined): unknown => {
        if (!n) return null;
        if (n.t === 'tabs') {
          const panels = (n.panels ?? []).filter((p) => p !== 'mixer' && p !== 'scenes');
          return panels.length ? { t: 'tabs', panels, active: panels[0] } : null;
        }
        const kids = (n.children ?? []).map((c) => strip(c as never));
        const keep = kids.map((k, i) => ({ k, s: (n.sizes ?? [])[i] ?? 1 })).filter((e) => e.k);
        if (keep.length === 0) return null;
        if (keep.length === 1) return keep[0].k;
        return { ...n, children: keep.map((e) => e.k), sizes: keep.map((e) => e.s) };
      };
      layout.root = strip(cur?.root as never) as never;
      await req('workspace.save', { dockLayout: JSON.stringify(layout) });
      const back = await savedLayout();
      add('layout with a window on no monitor saved', !!back && back.floats[0]?.x === -20000);
    };

    // ---------------------------------------------------------------- scenario 4
    const scenario4 = async () => {
      const ok = await waitUntil(async () => (await panelList()).some((p) => p.panel === 'mixer'), 60, 200);
      const pl = await panelList();
      const m = pl.find((p) => p.panel === 'mixer');
      add('restart: the window that was on no monitor is back on one', ok && !!m && m.x > -5000 && m.y > -5000, JSON.stringify(m));
      await sleep(1500);
      const s = await savedLayout();
      add('the corrected position is saved', !!s && s.floats.length === 1 && s.floats[0].x > -5000, JSON.stringify(s?.floats));
      add('hidden scenes stay hidden', qa('.area-scenes').length === 0);
      await shot('recovered');
      // damaged layout: valid JSON, wrong structure
      await req('workspace.save', { dockLayout: JSON.stringify({ v: 1, root: { t: 'bogus', children: 5 }, hidden: 'x', floats: [] }) });
      const bad = await req<WorkspaceData>('workspace.get');
      add('damaged layout stored (the host only keeps it as JSON text)', !!bad.dockLayout && bad.dockLayout.includes('bogus'));
      let rejected = false;
      try {
        await req('workspace.save', { dockLayout: '{not json' });
      } catch {
        rejected = true;
      }
      add('text that is not JSON is refused by the host', rejected);
      let tooBig = false;
      try {
        await req('workspace.save', { dockLayout: JSON.stringify({ pad: 'x'.repeat(20000) }) });
      } catch {
        tooBig = true;
      }
      add('an oversized layout is refused by the host', tooBig);
    };

    // ---------------------------------------------------------------- scenario 5
    const scenario5 = async () => {
      await sleep(1500);
      add('damaged layout: default layout is used', inRow('scenes', 'sources', 'mixer', 'controls') && !!r('channels') && !!r('preview'));
      add('damaged layout: a notice tells the user', text(q('.statusbar')).includes('손상') || qa('[role="status"], .notice, .statusbar *').some((e) => text(e).includes('손상')));
      add('damaged layout: no panel window opened', (await panelList()).length === 0);
      await shot('damaged-default');
      await sleep(900);
      const s = await savedLayout();
      add('default layout is saved over the damaged one', !!s && !JSON.stringify(s).includes('bogus'));
    };

    void (async () => {
      try {
        if (mode === 1) await scenario1();
        else if (mode === 2) await scenario2();
        else if (mode === 3) await scenario3();
        else if (mode === 4) await scenario4();
        else if (mode === 5) await scenario5();
      } catch (e) {
        add('scenario aborted by an exception', false, String(e));
      }
      const failed = log.filter((s) => !s.ok).length;
      await say(`P15TEST RESULT mode=${mode} pass=${log.length - failed} fail=${failed} total=${log.length}`);
      setDone(true);
      await sleep(1200);
      if (new URLSearchParams(window.location.search).get('autoQuit') === '1') await bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
    })();
  }, [bridge, mode]);

  return (
    <div className="devtest" data-testid="p15-test" data-done={done ? '1' : '0'} style={{ position: 'fixed', right: 8, bottom: 40, zIndex: 5, maxWidth: 360, fontSize: 11, pointerEvents: 'none' }}>
      p15Test {mode}: {steps.filter((s) => s.ok).length}/{steps.length}
    </div>
  );
}
