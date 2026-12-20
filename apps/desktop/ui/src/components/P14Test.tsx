import { useEffect, useState } from 'react';
import { useApp } from '../app/context';
import type { AppSettings, ConfigSnapshot, EngineState, ProfileDoc, SourcesData, WorkspaceData } from '../protocol/types';

/**
 * Diagnostics only (dev server, ?p14Test=1..5): Phase 14 through the real host and the real UI.
 * 1: main layout (geometry, panel toggles, splitters, channel rail detail, studio mode, portrait,
 *    light theme, real start/stop of the three LOCAL test servers) on an existing (dev template) profile
 * 2: first run (--first-run, fresh settings): welcome, wizard, applied result, feature guide
 * 3: restart of 2: no welcome, guide from the help button, wizard from the help menu, nothing overwritten
 * 4: first run, "set up later" (fresh settings) 5: restart of 4
 * "P14SHOT <name>" lines tell tests/harness/desktop/shot.py when to capture OUR window.
 * Never touches a camera, a microphone, a screen source or a real platform. Not translated (test tool).
 */
type Step = { name: string; ok: boolean; detail: string };
let started = false;

export function P14Test({ mode }: { mode: number }) {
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
      void say(`P14TEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail.slice(0, 200)}` : ''}`);
    };
    const req = <T,>(cmd: Parameters<typeof bridge.request>[0], params: Record<string, unknown> = {}) => bridge.request<T>(cmd, params, 30000);
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const q = (sel: string) => document.querySelector<HTMLElement>(sel);
    const qa = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
    const rect = (sel: string) => q(sel)?.getBoundingClientRect() ?? null;
    const text = (el: Element | null) => el?.textContent ?? '';
    const waitEl = async (sel: string, tries = 50) => {
      for (let i = 0; i < tries; i += 1) {
        const el = q(sel);
        if (el) return el;
        // eslint-disable-next-line no-await-in-loop
        await sleep(150);
      }
      return null;
    };
    const waitGone = async (sel: string, tries = 50) => {
      for (let i = 0; i < tries; i += 1) {
        if (!q(sel)) return true;
        // eslint-disable-next-line no-await-in-loop
        await sleep(150);
      }
      return false;
    };
    const click = (sel: string) => {
      const el = q(sel);
      if (!el) return false;
      el.click();
      return true;
    };
    const step = () => q('[data-testid="wizard"]')?.getAttribute('data-step') ?? '';
    const shot = async (name: string) => {
      await say(`P14SHOT ${name}`);
      await sleep(1600); // the capture script grabs our window meanwhile
    };
    const list = () => req<ConfigSnapshot>('config.list');
    const activeProfile = async () => {
      const c = await list();
      return c.items.profile.find((p) => p.id === c.activeProfileId) as ProfileDoc;
    };
    const settings = () => req<AppSettings>('settings.get');
    const waitVideo = async (w: number, h: number) => {
      for (let i = 0; i < 80; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        const s = await req<EngineState>('engine.getState');
        if (s.ready && s.video && s.video.baseWidth === w && s.video.baseHeight === h) return s.video;
        // eslint-disable-next-line no-await-in-loop
        await sleep(250);
      }
      return null;
    };
    // One key press per frame, like a person holding an arrow key: each press measures the size it starts from.
    const press = async (get: () => Element | undefined, k: string, n: number) => {
      for (let i = 0; i < n; i += 1) {
        get()?.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
        // eslint-disable-next-line no-await-in-loop
        await sleep(90);
      }
    };
    const menuItem = (label: string) => qa('[role="menuitem"]').find((e) => text(e).includes(label));
    const helpMenu = () => qa('.topbar__menus button').find((b) => /도움말|Help/.test(text(b)));
    const noOverlap = (a: DOMRect, b: DOMRect) => a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;

    // ---------------------------------------------------------------- layout checks (shared)
    const layoutChecks = async (tag: string) => {
      const rail = rect('.area-rail');
      const prev = rect('.area-preview');
      const dock = rect('.area-dock');
      const sc = rect('.area-scenes');
      const so = rect('.area-sources');
      const mx = rect('.area-mixer');
      const ct = rect('.area-controls');
      const top = rect('.topbar');
      const status = rect('.statusbar');
      const all = !!(rail && prev && dock && sc && so && mx && ct && top && status);
      add(`${tag}: all areas exist`, all);
      if (!all || !rail || !prev || !dock || !sc || !so || !mx || !ct || !status) return;
      add(`${tag}: rail is a 48-64px column on the left`, rail.width >= 48 && rail.width <= 64 && rail.right <= prev.left + 1, `w=${rail.width}`);
      add(`${tag}: preview is wide and above the panel row`, prev.bottom <= dock.top + 1 && prev.width > dock.width * 0.95 && prev.height > dock.height, `preview ${prev.width}x${prev.height} dock ${dock.width}x${dock.height}`);
      add(`${tag}: scenes | sources | mixer | controls side by side`, sc.right <= so.left + 1 && so.right <= mx.left + 1 && mx.right <= ct.left + 1 && Math.abs(sc.top - ct.top) < 2, `${sc.left}|${so.left}|${mx.left}|${ct.left}`);
      add(`${tag}: controls panel is at the bottom right`, ct.right >= dock.right - 2 && ct.bottom >= dock.bottom - 2, `ct.right=${ct.right} dock.right=${dock.right}`);
      add(
        `${tag}: broadcast and record controls are in the controls panel, not the top bar`,
        !!q('.area-controls [data-testid="bcast-start"], .area-controls [data-testid="bcast-stop"]') && !!q('.area-controls [data-testid^="rec-"]') && !q('.topbar [data-testid^="bcast-"]'),
      );
      add(`${tag}: status bar below everything`, status.top >= dock.bottom - 1 && status.bottom <= window.innerHeight + 1);
      add(`${tag}: no page-level overflow`, document.documentElement.scrollWidth <= window.innerWidth + 1 && document.documentElement.scrollHeight <= window.innerHeight + 1, `${document.documentElement.scrollWidth}x${document.documentElement.scrollHeight} in ${window.innerWidth}x${window.innerHeight}`);
      add(`${tag}: panels do not overlap`, noOverlap(sc, so) && noOverlap(so, mx) && noOverlap(mx, ct));
    };

    // ---------------------------------------------------------------- scenario 1
    const scenario1 = async () => {
      const s0 = await settings();
      add('existing user: no first-run state', (s0.onboarding ?? '') === '', JSON.stringify(s0));
      await sleep(600);
      add('existing user: no welcome, no guide', !q('[data-testid="welcome"]') && !q('[data-testid="guide-card"]'));
      const p0 = await activeProfile();
      add('existing profile kept (dev template, 3 channels)', p0.outputs.length === 3, `${p0.name} outputs=${p0.outputs.length}`);
      await layoutChecks('main');
      add('window title is Onframe', document.title.startsWith('Onframe'), document.title);
      await shot('main-dark');

      add('rail has panel toggles', !!q('[data-testid="panel-toggle-scenes"]') && !!q('[data-testid="panel-toggle-sources"]') && !!q('[data-testid="panel-toggle-mixer"]'));
      click('[data-testid="panel-toggle-mixer"]');
      await sleep(400);
      add('mixer hidden by its toggle', !q('.area-mixer') && q('[data-testid="panel-toggle-mixer"]')?.getAttribute('aria-pressed') === 'false');
      click('[data-testid="panel-toggle-sources"]');
      await sleep(400);
      const ct1 = rect('.area-controls');
      const sc1 = rect('.area-scenes');
      add('with two panels hidden the rest still fits', !!ct1 && !!sc1 && ct1.right <= window.innerWidth && sc1.right <= ct1.left + 1);
      await shot('panels-hidden');
      await sleep(900); // workspace.save is debounced
      const w1 = await req<WorkspaceData>('workspace.get');
      const lay = (w1.layout ?? {}) as Record<string, number>;
      add('hidden panels are saved in the workspace', lay.hideMixer === 1 && lay.hideSources === 1, JSON.stringify(lay));
      click('[data-testid="panel-toggle-mixer"]');
      click('[data-testid="panel-toggle-sources"]');
      await sleep(500);
      add('panels shown again', !!q('.area-mixer') && !!q('.area-sources'));

      // resizing: keyboard on the splitters (16 px per press), then double click = default
      const seps = qa('.dock-splitter');
      add('splitters between the panels', seps.length === 3, `n=${seps.length}`);
      const w0 = rect('.area-scenes')?.width ?? 0;
      await press(() => qa('.dock-splitter')[0], 'ArrowRight', 4);
      await sleep(300);
      const w2 = rect('.area-scenes')?.width ?? 0;
      add('scenes panel gets wider with its splitter', w2 > w0 + 40, `${w0} -> ${w2}`);
      const s1w = rect('.area-sources')?.width ?? 0;
      await press(() => qa('.dock-splitter')[1], 'ArrowLeft', 3);
      await sleep(300);
      add('sources panel gets narrower', (rect('.area-sources')?.width ?? 0) < s1w - 30, `${s1w} -> ${rect('.area-sources')?.width}`);
      const c0 = rect('.area-controls')?.width ?? 0;
      await press(() => qa('.dock-splitter')[2], 'ArrowLeft', 3);
      await sleep(300);
      add('controls panel gets wider (splitter on its left)', (rect('.area-controls')?.width ?? 0) > c0 + 30, `${c0} -> ${rect('.area-controls')?.width}`);
      const h0 = rect('.area-dock')?.height ?? 0;
      await press(() => q('.area-h1') ?? undefined, 'ArrowUp', 4);
      await sleep(300);
      add('bottom row gets taller, preview shrinks', (rect('.area-dock')?.height ?? 0) > h0 + 40, `${h0} -> ${rect('.area-dock')?.height}`);
      await layoutChecks('resized');
      await shot('resized');
      for (const s of qa('.dock-splitter')) s.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      q('.area-h1')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await sleep(400);
      add('double click restores the default sizes', Math.abs((rect('.area-scenes')?.width ?? 0) - w0) < 3 && Math.abs((rect('.area-dock')?.height ?? 0) - h0) < 3, `${rect('.area-scenes')?.width} vs ${w0}`);

      await req('diag.resizeWindow', { width: 1100, height: 720 });
      await sleep(900);
      await layoutChecks('small window');
      await shot('small-window');
      await req('diag.resizeWindow', { width: 1456, height: 939 });
      await sleep(700);

      // channel rail detail + real control of the local test servers
      const tiles = qa('[data-testid="channel-tile"]');
      add('three channel tiles on the rail', tiles.length === 3, `n=${tiles.length}`);
      tiles[0]?.click();
      const detail = await waitEl('[data-testid="channel-detail"]');
      const railR = rect('.area-rail');
      const dR = detail?.closest('.rail-detail')?.getBoundingClientRect() ?? detail?.getBoundingClientRect();
      add('channel detail opens to the right of the rail', !!detail && !!railR && !!dR && dR.left >= railR.right - 1, `detail.left=${dR?.left} rail.right=${railR?.right}`);
      await shot('channel-detail');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      add('channel detail closes with Escape', await waitGone('[data-testid="channel-detail"]'));

      click('[data-testid="bcast-start"]');
      let live = 0;
      for (let i = 0; i < 60 && live < 3; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await sleep(500);
        live = qa('[data-testid="channel-tile"][data-state="Streaming"]').length;
      }
      add('start broadcast: all 3 channel tiles show LIVE', live === 3, `live=${live}`);
      add('controls panel shows on-air and a stop button', !!q('.area-controls [data-testid="bcast-stop"]') && text(q('[data-testid="bcast-status"]')).includes('3'));
      await shot('live');
      qa('[data-testid="channel-tile"]')[0]?.click();
      await waitEl('[data-testid="channel-stop"]');
      click('[data-testid="channel-stop"]');
      let a = '';
      for (let i = 0; i < 80; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await sleep(500);
        a = qa('[data-testid="channel-tile"]')[0]?.getAttribute('data-state') ?? '';
        if (a === 'Idle') break;
      }
      add('single channel stop leaves the other two live', a === 'Idle' && qa('[data-testid="channel-tile"][data-state="Streaming"]').length === 2, `first=${a}`);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await sleep(300);
      click('[data-testid="bcast-stop"]');
      add('ending a live broadcast asks first (from the controls panel)', !!(await waitEl('[data-testid="bcast-confirm"]')));
      click('[data-testid="bcast-confirm-stop"]');
      let idle = false;
      for (let i = 0; i < 90 && !idle; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await sleep(500);
        idle = qa('[data-testid="channel-tile"]').every((t) => t.getAttribute('data-state') === 'Idle');
      }
      add('stop all: every channel idle again', idle);

      await req('studio.set', { enabled: true });
      await sleep(1200);
      await layoutChecks('studio');
      add('studio bar visible in the preview header', !!q('[data-testid="studio-bar"]'));
      await shot('studio');
      await req('studio.set', { enabled: false });
      await sleep(600);

      const p = await activeProfile();
      await req('config.update', { kind: 'profile', id: p.id, data: { video: { ...p.video, baseWidth: 1080, baseHeight: 1920, outputWidth: 0, outputHeight: 0 } } });
      add('portrait canvas applied by the engine', !!(await waitVideo(1080, 1920)));
      await sleep(900);
      await layoutChecks('portrait');
      const slot = rect('[data-testid="preview-slot"]');
      add('portrait preview slot is inside the window', !!slot && slot.height > 200 && slot.bottom <= window.innerHeight, `${slot?.width}x${slot?.height}`);
      await shot('portrait');
      await req('config.update', { kind: 'profile', id: p.id, data: { video: { ...p.video } } });
      await waitVideo(p.video.baseWidth, p.video.baseHeight);
      await sleep(600);

      click('[data-testid="tool-theme"]');
      await sleep(700);
      add('light theme applied', document.documentElement.dataset.theme === 'light');
      await layoutChecks('light');
      await shot('main-light');
      click('[data-testid="tool-theme"]');
      await sleep(500);
      add('existing profile unchanged at the end', (await activeProfile()).outputs.length === 3);
    };

    // ---------------------------------------------------------------- scenario 2
    const scenario2 = async () => {
      const s0 = await settings();
      add('new user: onboarding is pending', s0.onboarding === 'pending', JSON.stringify(s0));
      const c0 = await list();
      const p0 = c0.items.profile.find((p) => p.id === c0.activeProfileId) as ProfileDoc;
      add('new user: one empty profile, no Local A/B/C, no channel', c0.items.profile.length === 1 && p0.outputs.length === 0 && !c0.items.streamPreset.some((x) => x.name.startsWith('Local')), `${p0.name} presets=${c0.items.streamPreset.length}`);
      const a0 = c0.items.audioPreset[0] as unknown as { desktopDevice: string; micDevice: string };
      add('new user: audio devices start disabled', a0.desktopDevice === 'disabled' && a0.micDevice === 'disabled');
      const welcome = await waitEl('[data-testid="welcome"]');
      add('welcome shown with the four choices', !!welcome && !!q('[data-testid="welcome-wizard"]') && !!q('[data-testid="welcome-obs"]') && !!q('[data-testid="welcome-manual"]') && !!q('[data-testid="welcome-later"]'));
      await shot('welcome');
      click('[data-testid="welcome-wizard"]');
      await waitEl('[data-testid="wizard"]');
      add('wizard opens at step 1', step() === 'goal');
      await shot('wiz-1-goal');
      click('[data-testid="wiz-purpose-lecture"]');
      click('[data-testid="wiz-platform-twitch"]');
      await sleep(200);
      click('[data-testid="wiz-next"]');
      await sleep(300);
      add('step 2: screen shape', step() === 'shape');
      click('[data-testid="wiz-shape-portrait"]');
      await sleep(200);
      const m = text(q('[data-testid="wiz-size"]')).match(/(\d+)×(\d+)/);
      add('portrait picks a tall size', !!m && Number(m[2]) > Number(m[1]), text(q('[data-testid="wiz-size"]')));
      await shot('wiz-2-shape');
      click('[data-testid="wiz-shape-custom"]');
      await sleep(250);
      add('custom shows the resolution editor', !!q('[data-testid="res-wiz"]'));
      await shot('wiz-2b-custom');
      click('[data-testid="wiz-shape-portrait"]');
      click('[data-testid="wiz-next"]');
      await sleep(300);
      const hwText = text(q('[data-testid="wiz-hardware"]'));
      add('step 3: encoder list from the engine', step() === 'hardware' && (hwText.includes('nvenc') || hwText.includes('x264')), hwText.slice(0, 120));
      await shot('wiz-3-hardware');
      click('[data-testid="wiz-next"]');
      await sleep(300);
      add('step 4: recommendation shown', step() === 'quality' && /\d+ kbps/.test(text(q('[data-testid="wiz-bitrate-rec"]'))), text(q('[data-testid="wiz-bitrate-rec"]')));
      await shot('wiz-4-quality');
      click('[data-testid="wiz-next"]');
      await sleep(400);
      add('step 5: audio devices are OFF by default', step() === 'audio' && !(q('[data-testid="wiz-desktop-on"]') as HTMLInputElement).checked && !(q('[data-testid="wiz-mic-on"]') as HTMLInputElement).checked);
      await shot('wiz-5-audio');
      click('[data-testid="wiz-next"]');
      await sleep(300);
      add('step 6: starter scene defaults to empty', step() === 'scene' && q('[data-testid="wiz-scene-empty"]')?.getAttribute('aria-checked') === 'true');
      await shot('wiz-6-scene');
      click('[data-testid="wiz-next"]');
      await sleep(300);
      add('step 7: review with upload estimate', step() === 'review' && /Mbps/.test(text(q('[data-testid="wiz-upload"]'))), text(q('[data-testid="wiz-upload"]')).slice(0, 100));
      await shot('wiz-7-review');
      const prof0 = await activeProfile();
      const items0 = (await req<SourcesData>('source.list')).items.length;
      click('[data-testid="wiz-finish"]');
      const form = await waitEl('[data-testid="channel-add-form"]', 80);
      add('finish opens the add-channel form with the chosen platform and the wizard values', !!form && text(form).includes('Twitch') && !!q('[data-testid="channel-add-wizard-note"]'), text(q('[data-testid="channel-add-wizard-note"]')));
      await shot('channel-add-from-wizard');
      const prof1 = await activeProfile();
      add('wizard result saved: portrait canvas, 30 FPS (lecture)', prof1.video.baseHeight > prof1.video.baseWidth && prof1.video.fps === 30 && prof0.video.baseWidth !== prof1.video.baseWidth, JSON.stringify(prof1.video));
      const ap = (await list()).items.audioPreset[0] as unknown as { desktopDevice: string; micDevice: string };
      add('no audio device was enabled (the user chose none)', ap.desktopDevice === 'disabled' && ap.micDevice === 'disabled');
      const items1 = (await req<SourcesData>('source.list')).items.length;
      add('no screen or camera source was added (empty scene chosen)', items1 === items0, `${items0} -> ${items1}`);
      add('onboarding is done after the wizard', (await settings()).onboarding === 'done');
      add('the wizard created no channel (no key, no server)', (await activeProfile()).outputs.length === 0);
      qa('.ui-dialog__actions button').find((b) => /취소|Cancel/.test(text(b)))?.click();
      const card = await waitEl('[data-testid="guide-card"]', 60);
      add('feature guide starts after the dialogs close', !!card);
      const ids: string[] = [];
      for (let i = 0; i < 6; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await sleep(450);
        const c = q('[data-testid="guide-card"]');
        if (!c) break;
        ids.push(c.getAttribute('data-step') ?? '');
        const ring = rect('[data-testid="guide-ring"]');
        const cr = c.getBoundingClientRect();
        add(`guide step ${i + 1} (${ids[i]}): card inside the window${ring ? ', ring present' : ', no target'}`, cr.left >= 0 && cr.top >= 0 && cr.right <= window.innerWidth && cr.bottom <= window.innerHeight, `card=${Math.round(cr.left)},${Math.round(cr.top)} ${Math.round(cr.width)}x${Math.round(cr.height)}`);
        if (ids[i] === 'preview') {
          const slot = rect('[data-testid="preview-slot"]');
          add('guide ring does not cover the preview video area', !!ring && !!slot && slot.left >= ring.left + 3 && slot.top >= ring.top + 3 && slot.right <= ring.right - 3 && slot.bottom <= ring.bottom - 3);
        }
        // eslint-disable-next-line no-await-in-loop
        await shot(`guide-${i + 1}-${ids[i]}`);
        if (i === 2) {
          click('[data-testid="guide-prev"]');
          // eslint-disable-next-line no-await-in-loop
          await sleep(300);
          add('guide: previous goes back one step', q('[data-testid="guide-card"]')?.getAttribute('data-step') === 'preview');
          click('[data-testid="guide-next"]');
          // eslint-disable-next-line no-await-in-loop
          await sleep(300);
        }
        click('[data-testid="guide-next"]');
      }
      add('guide ran through all six steps in order', ids.join(',') === 'channel,preview,scenes,mixer,controls,tools', ids.join(','));
      add('guide closed after the last step', await waitGone('[data-testid="guide-card"]'));
      await sleep(300);
      add('guide completion remembered by the host', (await settings()).guideSeen === true);
      await layoutChecks('after first run');
      await shot('after-first-run');
    };

    // ---------------------------------------------------------------- scenario 3
    const scenario3 = async () => {
      const s = await settings();
      add('restart: onboarding done, guide seen', s.onboarding === 'done' && s.guideSeen === true, JSON.stringify(s));
      await sleep(900);
      add('restart: no welcome and no automatic guide', !q('[data-testid="welcome"]') && !q('[data-testid="guide-card"]'));
      const p0 = await activeProfile();
      add('restart: wizard result persisted (portrait, 30 FPS)', p0.video.baseHeight > p0.video.baseWidth && p0.video.fps === 30, JSON.stringify(p0.video));
      click('[data-testid="tool-guide"]');
      add('guide opens again from the help button', !!(await waitEl('[data-testid="guide-card"]')));
      click('[data-testid="guide-skip"]');
      add('skip closes the guide', await waitGone('[data-testid="guide-card"]'));
      click('[data-testid="tool-guide"]');
      await waitEl('[data-testid="guide-card"]');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      add('Escape closes the guide too', await waitGone('[data-testid="guide-card"]'));
      helpMenu()?.click();
      await sleep(300);
      menuItem('마법사')?.click();
      add('wizard opens from the Help menu', !!(await waitEl('[data-testid="wizard"]')));
      click('[data-testid="wiz-cancel"]');
      add('cancel closes the wizard (no welcome for an existing user)', (await waitGone('[data-testid="wizard"]')) && !q('[data-testid="welcome"]'));
      const p1 = await activeProfile();
      add('cancelled wizard changed nothing', JSON.stringify(p1.video) === JSON.stringify(p0.video));
      await layoutChecks('restart');
    };

    // ---------------------------------------------------------------- scenarios 4 / 5
    const scenario4 = async () => {
      add('new user: onboarding pending', (await settings()).onboarding === 'pending');
      await waitEl('[data-testid="welcome"]');
      click('[data-testid="welcome-later"]');
      await sleep(900);
      add('set up later: welcome closed, no guide', !q('[data-testid="welcome"]') && !q('[data-testid="guide-card"]'));
      add('host remembers "later"', (await settings()).onboarding === 'later');
      const c = await list();
      add('profile untouched (empty, no channels)', (c.items.profile[0] as ProfileDoc).outputs.length === 0);
      await layoutChecks('later');
      await shot('later');
    };
    const scenario5 = async () => {
      add('restart after "later": still later', (await settings()).onboarding === 'later');
      await sleep(900);
      add('no welcome on the next start', !q('[data-testid="welcome"]') && !q('[data-testid="guide-card"]'));
      helpMenu()?.click();
      await sleep(300);
      menuItem('마법사')?.click();
      add('wizard can still be started from Help', !!(await waitEl('[data-testid="wizard"]')));
      click('[data-testid="wiz-cancel"]');
      await waitGone('[data-testid="wizard"]');
      add('cancel from Help does not bring back the welcome', !q('[data-testid="welcome"]'));
    };

    const scenarios: Record<number, () => Promise<void>> = { 1: scenario1, 2: scenario2, 3: scenario3, 4: scenario4, 5: scenario5 };
    void (scenarios[mode] ?? scenario1)()
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(() => {
        setDone(true);
        const failed = log.filter((x) => !x.ok).length;
        void say(`P14TEST RESULT mode=${mode} passed=${log.length - failed}/${log.length}`).then(() => {
          if (new URLSearchParams(window.location.search).get('autoQuit') === '1') void bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
        });
      });
  }, [bridge, mode]);

  const failed = steps.filter((s) => !s.ok).length;
  return (
    <div className="p13-test small mono" data-testid="p14-test">
      <strong>
        p14Test {mode}: {done ? `done, ${steps.length - failed}/${steps.length} passed` : 'running…'}
      </strong>
    </div>
  );
}
