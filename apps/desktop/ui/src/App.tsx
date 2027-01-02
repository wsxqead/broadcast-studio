import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { bridge } from './app/bridgeInstance';
import { testQuery } from './app/testBuild';
import { createActions } from './app/actions';
import { AppContext, type AppContextValue } from './app/context';
import { CHANNEL_DEFAULTS_KEY, parseChannelDefaults } from './app/channelDefaults';
import { ChannelAddDialog } from './components/ChannelAddDialog';
import { DiagExportDialog } from './components/DiagExportDialog';
import { ScreenshotDialog } from './components/ScreenshotDialog';
import { CustomOutputDialog } from './components/CustomOutputDialog';
import { LogDialog } from './components/LogDialog';
import { ProjectorDialog } from './components/ProjectorDialog';
import { toggleFilter, toggleSource, toggleItem } from './app/toggles';
import { FeatureGuide } from './components/FeatureGuide';
import { SetupWizard, type ChannelDefaults } from './components/SetupWizard';
import { WelcomeDialog, type WelcomeChoice } from './components/WelcomeDialog';
import { ConfigManager } from './components/ConfigManager';
import { RecordingFilesDialog } from './components/RecordingFilesDialog';
import { PreflightDialog } from './components/PreflightDialog';
import { AboutDialog, CloseDialog, SettingsDialog, ShutdownOverlay } from './components/Dialogs';
import { StatusBar } from './components/StatusBar';
import { PropertiesPanel } from './components/PropertiesPanel';
const CollabPanel = lazy(() => import('./components/CollabPanel').then((m) => ({ default: m.CollabPanel })));
const CollabSound = lazy(() => import('./components/CollabPanel').then((m) => ({ default: m.CollabSound })));
import { FilterPanel } from './components/FilterPanel';
import { AudioAdvancedDialog } from './components/AudioAdvancedDialog';
import { TransformPanel } from './components/TransformPanel';
import { DockBoundsSync } from './components/DockColumn';
import { DockWorkspace, WindowPanel } from './components/DockWorkspace';
import { DockManager } from './components/DockManager';
import { StatsView } from './components/StatsView';
import { applyAppearance, cleanAppearance, saveAppearance, storedAppearance, APPEARANCE_KEY } from './app/appearance';
import { HotkeyDialog } from './components/HotkeyDialog';
import { SceneSwitcherDialog } from './components/SceneSwitcherDialog';
import { InstanceDialog } from './components/InstanceDialog';
import { VirtualCameraDialog } from './components/VirtualCameraDialog';
import { PluginsDialog } from './components/PluginsDialog';
import { RemoteControlDialog } from './components/RemoteControlDialog';
import { ScriptsDialog } from './components/ScriptsDialog';
import { MissingFilesDialog } from './components/MissingFilesDialog';
import { ObsImportDialog } from './components/ObsImportDialog';
import { CrashNoticeDialog, UpdateDialog } from './components/UpdateDialog';
import { chordOf, findBinding, isEditableTarget } from './app/hotkeys';
import { useAnyModalOpen } from './app/modal';
import { TopBar, type Theme } from './components/TopBar';
import { sanitizeLayout } from './app/layoutPrefs';
import {
  DETACHABLE,
  defaultLayout,
  detachPanel,
  layoutFromLegacy,
  parseDockLayout,
  placeBack,
  serializeDockLayout,
  showPanel,
  togglePanel,
  updateFloat,
  type DockLayout,
  type PanelId,
} from './app/dockLayout';
import { DockContext, useDockLayout, type DockContextValue } from './app/dockState';
import { BRAND_NAME_EN, BRAND_NAME_KO } from './brand/brand';
import { LangContext, translate, type Lang, isLang, LANG_IDS } from './i18n';
import { describeError } from './app/errors';
import { BridgeError } from './protocol/bridge';
import {
  EVENTS,
  type AppInfo,
  type CrashInfo,
  type AppSettings,
  type Command,
  type ConfigKind,
  type ConfigSnapshot,
  type EditorMode,
  type EditorState,
  type EngineState,
  type DockList,
  type EventName,
  type HotkeyAction,
  type HotkeyBinding,
  type HotkeyState,
  type ProfileDoc,
  type WorkspaceData,
} from './protocol/types';
import { setLevels } from './state/levels';
import { activeOutputCount, initialState, reducer } from './state/store';

// Diagnostics (dev server / test bundle only, empty in the product build):
// ?keepPreview=1 keeps the native preview visible under dialogs, ?pingTest=N
// measures N diag.ping round trips (W-2); the scenarios live in testing/TestLayer.
const query = testQuery;
const keepPreviewUnderDialogs = query.get('keepPreview') === '1';
const pingTestCount = Number(query.get('pingTest') ?? 0);
const configTest = Number(query.get('configTest') ?? 0);
// Phase 15: ?panel=<id> = a detached panel window of the host (one panel, same engine, same protocol).
const panelParam = new URLSearchParams(window.location.search).get('panel');
// 'stats' is a window of its own, not a panel of the layout (WP2 bundle 4).
const WINDOW_PANEL: PanelId | 'stats' | null =
  panelParam === 'stats' ? 'stats' : panelParam && (DETACHABLE as readonly string[]).includes(panelParam) ? (panelParam as PanelId) : null;
const STATS_RECT_KEY = 'ui.statsRect';
applyAppearance(storedAppearance());

function storedStatsRect(): { x: number; y: number; width: number; height: number } | undefined {
  try {
    const r = JSON.parse(window.localStorage.getItem(STATS_RECT_KEY) ?? 'null');
    return r && [r.x, r.y, r.width, r.height].every((v) => Number.isInteger(v)) ? r : undefined;
  } catch {
    return undefined;
  }
}
const platformTest = Number(query.get('platformTest') ?? 0);
// Written inline (not via TEST_BUNDLE) so the bundler can drop the dynamic import in the product build.
const TestLayer = import.meta.env.DEV || import.meta.env.MODE === 'test-bundle' ? lazy(() => import('./testing/TestLayer')) : null;

function runPingTest(n: number): Promise<number[]> {
  const times: number[] = [];
  // Sequential on purpose (each round trip measured alone): a promise chain, not await in a loop.
  const step = (i: number): Promise<number[]> => {
    if (i >= n) return Promise.resolve(times);
    const t0 = performance.now();
    return bridge.request('diag.ping', { t: i }).then(() => {
      times.push(performance.now() - t0);
      return step(i + 1);
    });
  };
  return step(0);
}

function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function stored<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  const v = window.localStorage.getItem(key) as T | null;
  return v && allowed.includes(v) ? v : fallback;
}

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [theme, setTheme] = useState<Theme>(() => stored('ui.theme', 'dark', ['dark', 'light'] as const));
  const [lang, setLang] = useState<Lang>(() => stored('ui.lang', 'ko', LANG_IDS));
  const [dialog, setDialog] = useState<'settings' | 'about' | 'config' | 'docks' | 'hotkeys' | 'instances' | 'scripts' | 'missing' | 'remote' | 'plugins' | 'switcher' | 'vcam' | 'screenshot' | 'projector' | 'custom' | 'log' | 'diag' | 'obsImport' | 'update' | 'channelAdd' | 'preflight' | 'recordings' | 'welcome' | 'wizard' | null>(null);
  const [takenAtStart, setTakenAtStart] = useState(0);
  // Phase 14: first-run state (host onboarding), the feature guide and the wizard's channel defaults.
  const [onboarding, setOnboarding] = useState<AppSettings['onboarding']>('');
  const guideSeen = useRef(false);
  const [showGuide, setShowGuide] = useState(false);
  const [guidePending, setGuidePending] = useState(false);
  const [channelDefaults, setChannelDefaults] = useState<ChannelDefaults | null>(() => parseChannelDefaults(window.localStorage.getItem(CHANNEL_DEFAULTS_KEY)));
  // The wizard's platform, for the next "add channel" dialog only.
  const [suggestedPlatform, setSuggestedPlatform] = useState<string | undefined>(undefined);
  const [crash, setCrash] = useState<CrashInfo | null>(null);
  const [dockInitial, setDockInitial] = useState<string | undefined>(undefined);
  // Keyboard shortcuts (Phase 5.5): the host's list; local ones are matched here.
  const [hotkeyBindings, setHotkeyBindings] = useState<HotkeyBinding[]>([]);
  const [configInitial, setConfigInitial] = useState<{ kind: ConfigKind; id?: string } | undefined>(undefined);
  // Host settings are the truth (Phase 5.1); localStorage only paints the first frame.
  const settingsLoaded = useRef(false);
  const workspaceLoaded = useRef(false);
  const [workspaceKick, setWorkspaceKick] = useState(0);
  const [previewEnabled, setPreviewEnabled] = useState(() => window.localStorage.getItem('ui.preview') !== 'off');
  const [editing, setEditing] = useState<{ sourceId: string; created?: { sceneId: string; itemId: number } } | null>(null);
  const [transformTarget, setTransformTarget] = useState<{ sceneId: string; itemId: number } | null>(null);
  // Phase 5.4: filter panel (floating, one at a time with the others) and advanced audio dialog.
  const [filtersFor, setFiltersFor] = useState<string | null>(null);
  // Co-broadcast panel: its code (and the call library) is loaded only when first opened.
  const [collabOpen, setCollabOpen] = useState(false);
  const [collabUsed, setCollabUsed] = useState(false);
  if (collabOpen && !collabUsed) setCollabUsed(true);
  const [advancedAudio, setAdvancedAudio] = useState<{ focus?: string } | null>(null);
  // Preview editor options from the host workspace, applied once the engine is ready (Phase 5.3).
  const [editorPrefs, setEditorPrefs] = useState<(Partial<Pick<EditorState, 'snap' | 'snapScreen' | 'snapCenter' | 'snapSources' | 'safeAreas' | 'spacing' | 'snapDistance'>> & { mode?: EditorMode }) | null>(null);
  const editorPrefsApplied = useRef(false);
  const anyModal = useAnyModalOpen();
  const dockState = useDockLayout();
  const layout = dockState.layout;
  const updateLayout = dockState.update;
  const layoutRef = useRef<DockLayout>(layout);
  useEffect(() => {
    layoutRef.current = layout;
  }, [layout]);
  // Panel windows the host has open (a panel is in layout.floats exactly while its window exists).
  const openWins = useRef<Set<PanelId>>(new Set());
  const applyWorkspaceRef = useRef<((w: WorkspaceData) => void) | null>(null);
  const panelWindowRef = useRef<((d: { panel: string; state: string; x: number; y: number; width: number; height: number }) => void) | null>(null);
  const [workspaceReady, setWorkspaceReady] = useState(false);

  useEffect(() => {
    window.localStorage.setItem('ui.preview', previewEnabled ? 'on' : 'off');
  }, [previewEnabled]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem('ui.theme', theme);
  }, [theme]);
  // For the host event handlers, which are subscribed once: the language chosen now, not the one at start.
  const langRef = useRef(lang);
  useEffect(() => {
    langRef.current = lang;
    document.documentElement.lang = lang;
    window.localStorage.setItem('ui.lang', lang);
  }, [lang]);
  useEffect(() => {
    if (settingsLoaded.current && !WINDOW_PANEL) void bridge.request('settings.set', { theme, language: lang }).catch(() => undefined);
  }, [theme, lang]);
  // A panel window follows the theme and language chosen in the main window (same storage, other window).
  useEffect(() => {
    if (!WINDOW_PANEL) return undefined;
    const on = (e: StorageEvent) => {
      if (e.key === 'ui.theme' && (e.newValue === 'dark' || e.newValue === 'light')) setTheme(e.newValue);
      if (e.key === 'ui.lang' && isLang(e.newValue)) setLang(e.newValue);
      if (e.key === APPEARANCE_KEY) applyAppearance(storedAppearance());
    };
    window.addEventListener('storage', on);
    return () => window.removeEventListener('storage', on);
  }, []);
  useEffect(() => {
    if (!workspaceLoaded.current || WINDOW_PANEL) return undefined;
    const ed = state.editor;
    const editor =
      editorPrefsApplied.current && ed
        ? {
            previewEditMode: ed.mode,
            previewSnap: ed.snap,
            previewSnapScreen: ed.snapScreen,
            previewSnapCenter: ed.snapCenter,
            previewSnapSources: ed.snapSources,
            previewSafeAreas: ed.safeAreas,
            previewSpacing: ed.spacing,
            previewSnapDistance: ed.snapDistance,
          }
        : {};
    const timer = window.setTimeout(() => {
      void bridge.request('workspace.save', { dockLayout: serializeDockLayout(layout), previewEnabled, ...editor }).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [layout, previewEnabled, workspaceKick, JSON.stringify([state.editor?.mode, state.editor?.snap, state.editor?.snapScreen, state.editor?.snapCenter, state.editor?.snapSources, state.editor?.safeAreas, state.editor?.spacing, state.editor?.snapDistance])]); // eslint-disable-line react-hooks/exhaustive-deps -- only the editor options matter

  const sync = useCallback(async () => {
    try {
      const s = await bridge.request<EngineState>('engine.getState');
      dispatch({ type: 'hydrate', state: s });
    } catch {
      // engine.ready will trigger another sync
    }
  }, []);

  // Event subscriptions + initial state synchronization.
  useEffect(() => {
    if (!bridge.connected) {
      dispatch({ type: 'host', status: 'no_host' });
      return;
    }
    const offs = EVENTS.map((name: EventName) =>
      bridge.on(name, (data) => {
        if (name === 'audio.level') {
          setLevels((data as { levels: [] }).levels);
          return;
        }
        if (name === 'panel.window') {
          panelWindowRef.current?.(data as { panel: string; state: 'opened' | 'moved' | 'closed'; x: number; y: number; width: number; height: number });
          return;
        }
        if (name === 'engine.ready') {
          void sync();
          setEditing(null); // the scene collection was reloaded (profile change)
          setTransformTarget(null);
          setFiltersFor(null);
        }
        if (name === 'account.flextvPrepareFailed') {
          const d = data as { reason: string };
          const why = describeError(langRef.current, new BridgeError('rejected', d.reason));
          dispatch({ type: 'notice', level: 'error', text: translate(langRef.current, 'notice.flextvPrepare', { d: why }), at: Date.now() });
        }
        if (name === 'output.error') {
          const d = data as { id: string; name?: string; message: string };
          dispatch({ type: 'notice', level: 'error', text: `${d.name ?? d.id}: ${d.message}`, at: Date.now() });
        }
        dispatch({ type: 'event', event: name, data } as never);
      }),
    );
    // Info and state are independent requests: run them in parallel.
    void Promise.all([
      bridge.request<AppInfo>('app.getInfo').then((info) => {
        dispatch({ type: 'info', info });
        if (info.crash && !WINDOW_PANEL) setCrash(info.crash);
        dispatch({ type: 'host', status: 'connected' });
      }),
      sync(),
      bridge.request<ConfigSnapshot>('config.list').then((config) => dispatch({ type: 'config', config })),
      bridge.request<AppSettings>('settings.get').then((s) => {
        if (s.theme === 'dark' || s.theme === 'light') setTheme(s.theme);
        if (isLang(s.language)) setLang(s.language);
        saveAppearance(cleanAppearance(s));
        settingsLoaded.current = true;
        guideSeen.current = !!s.guideSeen;
        setOnboarding(s.onboarding ?? '');
        if (s.onboarding === 'pending' && !WINDOW_PANEL) setDialog('welcome'); // new user: the welcome comes first
      }),
      bridge.request<DockList>('dock.list').then((docks) => dispatch({ type: 'docks', docks })),
      bridge.request<HotkeyState>('hotkey.get').then((h) => {
        setHotkeyBindings(h.bindings);
        setTakenAtStart(h.results.filter((r) => r.status === 'taken').length);
      }),
      bridge.request<WorkspaceData>('workspace.get').then((w) => {
        if (WINDOW_PANEL) return; // a panel window has no layout of its own
        // A workspace the UI never saved starts with the default layout (a cache in localStorage may belong to another settings folder).
        applyWorkspaceRef.current?.(w);
        setEditorPrefs({
          mode: w.previewEditMode,
          snap: w.previewSnap,
          snapScreen: w.previewSnapScreen,
          snapCenter: w.previewSnapCenter,
          snapSources: w.previewSnapSources,
          safeAreas: w.previewSafeAreas,
          spacing: w.previewSpacing,
          snapDistance: w.previewSnapDistance,
        });
        workspaceLoaded.current = true;
        setWorkspaceReady(true);
        if (w.fresh) setWorkspaceKick((k) => k + 1); // save the current (localStorage) values once
      }),
    ])
      .then(() => {
        if (pingTestCount > 0)
          return runPingTest(pingTestCount).then((times) => {
            const sorted = [...times].sort((a, b) => a - b);
            const text = `pingTest n=${times.length} p50=${percentile(sorted, 50).toFixed(2)}ms p99=${percentile(sorted, 99).toFixed(2)}ms max=${sorted[sorted.length - 1].toFixed(2)}ms`;
            dispatch({ type: 'notice', level: 'info', text, at: Date.now() });
          });
        return undefined;
      })
      .catch(() => dispatch({ type: 'host', status: 'no_host' }));
    return () => offs.forEach((off) => off());
  }, [sync]);

  const run = useCallback(
    async (cmd: Command, params: Record<string, unknown> = {}) => {
      try {
        const res = await bridge.request<{ notStarted?: { name: string }[]; noneIncluded?: boolean }>(cmd, params);
        if (cmd === 'output.startAll') {
          const names = res?.notStarted?.map((n) => n.name).join(', ');
          if (names) dispatch({ type: 'notice', level: 'error', text: translate(lang, 'notice.notStarted', { names }), at: Date.now() });
          else if (res?.noneIncluded) dispatch({ type: 'notice', level: 'error', text: translate(lang, 'notice.noneIncluded'), at: Date.now() });
        }
        return true;
      } catch (e) {
        const msg = describeError(lang, e);
        // Host refusals with a reason are already a full sentence.
        const reasoned = e instanceof BridgeError && e.message.includes('|');
        dispatch({ type: 'notice', level: 'error', text: reasoned ? msg : translate(lang, 'notice.commandFailed', { cmd, msg }), at: Date.now() });
        return false;
      }
    },
    [lang],
  );

  // Modal dialogs cover the whole window: the native preview is hidden while
  // they are open (menus and tooltips use occlusion rectangles instead, docs/25).
  const overlayOpen =
    !keepPreviewUnderDialogs && (dialog !== null || anyModal || state.closeRequest !== null || state.shutdown !== null || configTest > 0 || platformTest > 0);
  const openConfig = useCallback((kind: ConfigKind, id?: string) => {
    setConfigInitial({ kind, id });
    setDialog('config');
  }, []);
  // One floating panel at a time on the right side (properties, transform or filters).
  const editSource = useCallback((sourceId: string, created?: { sceneId: string; itemId: number }) => {
    setTransformTarget(null);
    setFiltersFor(null);
    setEditing({ sourceId, created });
  }, []);
  const editTransform = useCallback((sceneId: string, itemId: number) => {
    setEditing(null);
    setFiltersFor(null);
    setTransformTarget({ sceneId, itemId });
  }, []);
  const openFilters = useCallback((channelId: string) => {
    setEditing(null);
    setTransformTarget(null);
    setFiltersFor(channelId);
  }, []);
  const openAudioAdvanced = useCallback((focus?: string) => setAdvancedAudio({ focus }), []);
  // A global shortcut already registered by another program or instance does nothing here: say so.
  useEffect(() => {
    if (takenAtStart && !WINDOW_PANEL) dispatch({ type: 'notice', level: 'error', text: translate(lang, 'hotkeys.taken', { n: takenAtStart }), at: Date.now() });
  }, [takenAtStart, lang, dispatch]);
  // Said once per run when the browser component's background requests could not be turned off.
  const browserBlockError = state.capabilities?.browserBlockError ?? '';
  useEffect(() => {
    if (browserBlockError && !WINDOW_PANEL)
      dispatch({ type: 'notice', level: 'error', text: translate(lang, 'browser.blockFailed', { code: browserBlockError }), at: Date.now() });
  }, [browserBlockError, lang, dispatch]);
  const openHotkeys = useCallback(() => setDialog('hotkeys'), []);
  const openUpdate = useCallback(() => setDialog('update'), []);
  const openChannelAdd = useCallback(() => setDialog('channelAdd'), []);
  const openPreflight = useCallback(() => setDialog('preflight'), []);
  const openRecordings = useCallback(() => setDialog('recordings'), []);
  // Diagnostics (?shot=obsImport): open the OBS import dialog with its preview already made.
  const [obsAutoPreview, setObsAutoPreview] = useState(false);
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent).detail !== 'obsImport') return;
      setObsAutoPreview(true);
      setDialog('obsImport');
    };
    window.addEventListener('bs:devshot', on);
    return () => window.removeEventListener('bs:devshot', on);
  }, []);
  // Phase 14 ---------------------------------------------------------------
  const finishOnboarding = useCallback((value: 'done' | 'later') => {
    setOnboarding(value);
    void bridge.request('settings.set', { onboarding: value }).catch(() => undefined);
  }, []);
  const startGuideAfterDialogs = useCallback(() => {
    if (!guideSeen.current) setGuidePending(true);
  }, []);
  const onWelcome = useCallback(
    (c: WelcomeChoice) => {
      if (c === 'wizard') {
        setDialog('wizard');
        return;
      }
      finishOnboarding(c === 'later' ? 'later' : 'done');
      if (c === 'obs') setDialog('obsImport');
      else setDialog(null);
      if (c !== 'later') startGuideAfterDialogs();
    },
    [finishOnboarding, startGuideAfterDialogs],
  );
  const closeGuide = useCallback(() => {
    setShowGuide(false);
    setGuidePending(false);
    guideSeen.current = true;
    void bridge.request('settings.set', { guideSeen: true }).catch(() => undefined);
  }, []);
  const openGuide = useCallback(() => {
    setDialog(null);
    setGuidePending(false);
    setShowGuide(true);
  }, []);
  // The guide starts once no dialog or modal is open any more.
  const guideVisible = showGuide || (guidePending && dialog === null && !anyModal);

  const openDocks = useCallback((id?: string) => {
    setDockInitial(id);
    setDialog('docks');
  }, []);
  // Another workspace became active (layout, preview switch; the host reloads its docks).
  const applyWorkspace = useCallback(
    (w: WorkspaceData) => {
      // The previous workspace's panel windows close; the new layout opens its own.
      for (const p of [...openWins.current]) void bridge.request('panel.close', { panel: p }).catch(() => undefined);
      openWins.current.clear();
      const parsed = parseDockLayout(w.dockLayout);
      if (w.dockLayout && !parsed) dispatch({ type: 'notice', level: 'info', text: translate(lang, 'dock.notice.damaged'), at: Date.now() });
      dockState.replace(parsed ?? (w.layout ? layoutFromLegacy(sanitizeLayout(w.layout)) : defaultLayout()));
      setPreviewEnabled(w.previewEnabled ?? true);
    },
    [dockState, lang],
  );
  useEffect(() => {
    applyWorkspaceRef.current = applyWorkspace;
  }, [applyWorkspace]);

  // ---- Phase 15: detached panel windows -------------------------------------
  const onPanelWindow = (d: { panel: string; state: string; x: number; y: number; width: number; height: number }) => {
    if (!WINDOW_PANEL && d.panel === 'stats' && d.state !== 'closed') {
      window.localStorage.setItem(STATS_RECT_KEY, JSON.stringify({ x: d.x, y: d.y, width: d.width, height: d.height }));
      return;
    }
    if (WINDOW_PANEL || !(DETACHABLE as readonly string[]).includes(d.panel)) return;
    const p = d.panel as PanelId;
    if (d.state === 'closed') {
      // The window's close button (or its "dock back" button): the panel returns to the main window.
      openWins.current.delete(p);
      updateLayout((l) => placeBack(l, p));
    } else {
      updateLayout((l) => updateFloat(l, p, { x: d.x, y: d.y, width: d.width, height: d.height }));
    }
  };
  useEffect(() => {
    panelWindowRef.current = onPanelWindow;
  });
  const panelTitle = useCallback((p: PanelId) => translate(lang, 'dock.windowTitle', { panel: translate(lang, `dock.panel.${p}` as never), product: lang === 'ko' ? BRAND_NAME_KO : BRAND_NAME_EN }), [lang]);
  // layout.floats is the wish, openWins the fact: open what is missing, close what is no longer wanted.
  useEffect(() => {
    if (WINDOW_PANEL || !workspaceReady || !bridge.connected) return;
    const want = new Map(layout.floats.map((f) => [f.panel, f]));
    for (const f of layout.floats) {
      if (openWins.current.has(f.panel)) continue;
      openWins.current.add(f.panel);
      void bridge
        .request<{ x: number; y: number; width: number; height: number }>('panel.open', { panel: f.panel, title: panelTitle(f.panel), x: f.x, y: f.y, width: f.width, height: f.height })
        .then((r) => {
          if (r.x !== f.x || r.y !== f.y) {
            dispatch({ type: 'notice', level: 'info', text: translate(lang, 'dock.notice.restored'), at: Date.now() });
            updateLayout((l) => updateFloat(l, f.panel, { x: r.x, y: r.y, width: r.width, height: r.height }));
          }
        })
        .catch(() => {
          openWins.current.delete(f.panel);
          updateLayout((l) => placeBack(l, f.panel)); // could not open: the panel stays usable in the main window
        });
    }
    for (const p of [...openWins.current])
      if (!want.has(p)) {
        openWins.current.delete(p);
        void bridge.request('panel.close', { panel: p }).catch(() => undefined);
      }
  }, [layout.floats, workspaceReady, panelTitle, updateLayout, lang]);
  const dockCtx: DockContextValue = useMemo(
    () => ({
      layout: WINDOW_PANEL ? { ...defaultLayout(), locked: true } : layout,
      update: WINDOW_PANEL ? () => undefined : updateLayout,
      windowMode: WINDOW_PANEL !== null,
      toggle: (p) => {
        if (!WINDOW_PANEL) updateLayout((l) => togglePanel(l, p));
      },
      detach: (p) => {
        if (WINDOW_PANEL || !DETACHABLE.includes(p)) return;
        openWins.current.add(p);
        void bridge
          .request<{ x: number; y: number; width: number; height: number }>('panel.open', { panel: p, title: panelTitle(p) })
          .then((r) => updateLayout((l) => detachPanel(l, p, { x: r.x, y: r.y, width: r.width, height: r.height })))
          .catch((e) => {
            openWins.current.delete(p);
            dispatch({ type: 'notice', level: 'error', text: translate(lang, 'dock.notice.detachFailed', { msg: describeError(lang, e) }), at: Date.now() });
          });
      },
      redock: (p) => {
        if (WINDOW_PANEL) void bridge.request('panel.dock', { panel: p }).catch(() => undefined);
        else updateLayout((l) => placeBack(l, p));
      },
    }),
    [layout, updateLayout, panelTitle, lang],
  );
  // Switch to another saved workspace (View menu); the current one is saved first.
  const switchWorkspace = useCallback(
    async (id: string) => {
      try {
        await bridge.request('workspace.save', { dockLayout: serializeDockLayout(layoutRef.current), previewEnabled });
        const w = await bridge.request<WorkspaceData>('workspace.switch', { id });
        applyWorkspace(w);
      } catch (e) {
        dispatch({ type: 'notice', level: 'error', text: describeError(lang, e), at: Date.now() });
      }
    },
    [applyWorkspace, lang, previewEnabled],
  );
  // A browser dock that gets switched on (or is new) brings the dock panel into view.
  const visibleDocks = (state.docks?.docks ?? []).filter((d) => d.visible && !d.floating).length;
  const prevDocks = useRef<number | null>(null);
  useEffect(() => {
    if (WINDOW_PANEL || !state.docks) return;
    if (prevDocks.current !== null && visibleDocks > prevDocks.current) updateLayout((l) => showPanel(l, 'docks'));
    prevDocks.current = visibleDocks;
  }, [visibleDocks, state.docks, updateLayout]);
  const actions = useMemo(
    () =>
      createActions(run, async (setting, go) => {
        const settings = await bridge.request<AppSettings>('settings.get').catch(() => undefined);
        if (settings?.[setting] && !window.confirm(translate(lang, `auto.confirm.${setting}`))) return false;
        return go();
      }),
    [run, lang],
  );
  const ctx: AppContextValue = useMemo(
    () => ({
      bridge,
      state,
      dispatch,
      run,
      actions,
      overlayOpen,
      previewEnabled,
      setPreviewEnabled,
      openConfig,
      editSource,
      editTransform,
      openAudioAdvanced,
      openFilters,
      openDocks,
      openHotkeys,
      openUpdate,
      openChannelAdd,
      openPreflight,
      openRecordings,
    }),
    [state, run, actions, overlayOpen, previewEnabled, openConfig, editSource, editTransform, openAudioAdvanced, openFilters, openDocks, openHotkeys, openUpdate, openChannelAdd, openPreflight, openRecordings],
  );

  // Phase 5.5: keyboard shortcut actions are existing commands. Local chords
  // are matched here (never while typing, in a dialog or with a key held
  // down); global ones and keys pressed on the native preview arrive as
  // hotkey.triggered. Keys typed in a browser dock never reach either.
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const stopPressed = useRef(0);
  const runHotkey = useCallback(
    (action: HotkeyAction, arg: string | undefined, source = 'local') => {
      const s = stateRef.current;
      if (!s.engineReady || s.shutdown) return;
      if (action.startsWith('audio.pushTo')) return; // held keys: the host does them
      const label = translate(lang, `hotkeys.a.${action}`);
      dispatch({ type: 'notice', level: 'info', text: translate(lang, 'hotkeys.ran', { action: label }), at: Date.now() });
      switch (action) {
        case 'stream.start':
          // A tray menu entry is a click: it asks when the setting says so.
          void (source === 'tray' ? actions.outputStartAll() : run('output.startAll'));
          break;
        case 'stream.stop':
          if (source === 'tray') {
            void actions.outputStopAll();
            break;
          }
          // A key can be hit by accident: two presses within 2 s unless the user chose one.
          void bridge
            .request<AppSettings>('settings.get')
            .catch(() => undefined)
            .then((cfg) => {
              const now = Date.now();
              if (!cfg?.hotkeyStopSingle && activeOutputCount(stateRef.current) > 0 && now - stopPressed.current > 2000) {
                stopPressed.current = now;
                dispatch({ type: 'notice', level: 'info', text: translate(lang, 'b4.hotkey.again'), at: now });
                return;
              }
              stopPressed.current = 0;
              void run('output.stopAll');
            });
          break;
        case 'record.start':
          void run('recording.start');
          break;
        case 'record.stop':
          void run('recording.stop');
          break;
        case 'record.pause':
          void run('recording.pause');
          break;
        case 'record.unpause':
          void run('recording.resume');
          break;
        case 'record.split':
          void run('recording.split');
          break;
        case 'replay.start':
          void run('replay.start');
          break;
        case 'replay.stop':
          void run('replay.stop');
          break;
        case 'replay.save':
          void run('replay.save');
          break;
        case 'scene.select':
          if (arg) void run('scene.select', { sceneId: arg });
          break;
        case 'audio.toggleMute': {
          const ch = s.audio.find((c) => c.id === arg);
          if (ch) void run('audio.setMuted', { id: ch.id, muted: !ch.muted, undo: false });
          break;
        }
        case 'audio.mute':
        case 'audio.unmute':
          if (arg) void run('audio.setMuted', { id: arg, muted: action === 'audio.mute', undo: false });
          break;
        case 'media.stop':
        case 'media.next':
        case 'media.previous':
          if (arg) void run('source.mediaControl', { sourceId: arg, action: action.slice('media.'.length) });
          break;
        case 'source.show':
        case 'source.hide':
          if (arg) void toggleSource(bridge, run, arg, action === 'source.show');
          break;
        case 'item.toggle':
          if (arg) void toggleItem(bridge, run, arg);
          break;
        case 'virtualcam.start':
          void run('virtualcam.start');
          break;
        case 'virtualcam.stop':
          void run('virtualcam.stop');
          break;
        case 'transition.quick': {
          const q = s.transition?.quick?.[Number(arg) - 1];
          if (q) void run('studio.transition', { type: q.type, durationMs: q.durationMs });
          break;
        }
        case 'media.playPause':
        case 'media.restart':
          if (arg) void run('source.mediaControl', { sourceId: arg, action: action === 'media.restart' ? 'restart' : 'playPause' });
          break;
        case 'preview.toggle':
          setPreviewEnabled((on) => !on);
          break;
        case 'source.toggle':
          if (arg) void toggleSource(bridge, run, arg);
          break;
        case 'filter.toggle':
          if (arg) void toggleFilter(bridge, run, arg);
          break;
        case 'record.chapter':
          void run('recording.addChapter');
          break;
        case 'screenshot.program':
          void run('screenshot.take');
          break;
        case 'screenshot.source':
          // The argument is a source id; older bindings hold the name.
          if (arg)
            void bridge
              .request<{ sources: { id: string; name: string }[] }>('source.listAll')
              .catch(() => ({ sources: [] }))
              .then((r) => run('screenshot.take', { source: r.sources.find((x) => x.id === arg)?.name ?? arg }));
          break;
        case 'studio.toggle':
          void run('studio.set', { enabled: !s.scenes?.studio?.enabled });
          break;
        case 'studio.transition':
          void run('studio.transition');
          break;
        case 'engine.hotkey':
          if (arg)
            void bridge
              .request('hotkey.engineTrigger', { id: arg })
              .catch(() => dispatch({ type: 'notice', level: 'error', text: translate(lang, 'b5.hotkey.gone'), at: Date.now() }));
          break;
      }
    },
    [lang, run, actions],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || overlayOpen || isEditableTarget(e.target)) return;
      const chord = chordOf(e);
      const b = chord && findBinding(hotkeyBindings, chord);
      if (!b) {
        // F11: fullscreen interface, unless the user gave the key to a shortcut.
        if (e.key === 'F11' && !WINDOW_PANEL && !e.ctrlKey && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          void bridge.request('window.fullscreen').catch(() => undefined);
        }
        return;
      }
      e.preventDefault();
      // HK-03: a key pressed here means the program has the focus; the user may have turned shortcuts off then.
      void bridge
        .request<AppSettings>('settings.get')
        .catch(() => undefined)
        .then((cfg) => cfg?.hotkeyFocus !== 'offInFocus' && runHotkey(b.action, b.arg));
    };
    window.addEventListener('keydown', onKey);
    // Global shortcuts and keys on the native preview belong to the main window; a panel window would run them twice.
    const off = WINDOW_PANEL ? () => undefined : bridge.on('hotkey.triggered', (d) => runHotkey(d.action, d.arg || undefined, d.source));
    return () => {
      window.removeEventListener('keydown', onKey);
      off();
    };
  }, [hotkeyBindings, overlayOpen, runHotkey]);

  // Phase 5.3: editor options saved in the workspace, applied once the engine runs.
  useEffect(() => {
    if (!state.engineReady || !editorPrefs || editorPrefsApplied.current) return;
    const params: Record<string, unknown> = Object.fromEntries(Object.entries(editorPrefs).filter(([, v]) => v !== undefined));
    const done = () => {
      editorPrefsApplied.current = true;
    };
    if (Object.keys(params).length === 0) done();
    else void bridge.request('editor.set', params).then(done, done);
  }, [state.engineReady, editorPrefs]);

  // Files dropped on the window become sources of the shown scene. Without this the page would try to open them.
  const dropScene = state.sources?.sceneId ?? '';
  useEffect(() => {
    const isFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const over = (e: DragEvent) => {
      if (isFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      const files = e.dataTransfer?.files;
      if (!files?.length || !state.engineReady || !dropScene) return;
      bridge
        .request<{ skipped: number }>('source.addFiles', { sceneId: dropScene }, 20000, files)
        .then((r) => r.skipped > 0 && dispatch({ type: 'notice', level: 'error', text: translate(lang, 'sources.dropSkipped', { n: r.skipped }), at: Date.now() }))
        .catch((err: unknown) => dispatch({ type: 'notice', level: 'error', text: describeError(lang, err), at: Date.now() }));
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [state.engineReady, dropScene, lang]);

  // Undo / redo of placement edits (Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z) when the
  // focus is not in a text field or dialog. The native preview window has the
  // same keys while it has the focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || !state.engineReady || overlayOpen) return;
      const k = e.key.toLowerCase();
      if (k !== 'z' && k !== 'y') return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return;
      e.preventDefault();
      void bridge.request(k === 'y' || e.shiftKey ? 'editor.redo' : 'editor.undo').catch(() => undefined);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.engineReady, overlayOpen]);
  const live =
    activeOutputCount(state) > 0 || (state.recording !== null && state.recording.state !== 'Idle' && state.recording.state !== 'Failed');

  return (
    <LangContext.Provider value={lang}>
      <AppContext.Provider value={ctx}>
        <DockContext.Provider value={dockCtx}>
        <div className={`app${WINDOW_PANEL ? ' app--window' : ''}`}>
          {!WINDOW_PANEL && (
            <TopBar
              mode={state.info?.mode}
              onSettings={() => setDialog('settings')}
              onConfig={() => openConfig('profile')}
              onAbout={() => setDialog('about')}
              onUpdate={openUpdate}
              onQuit={() => void run('app.quit', { confirmed: false })}
              theme={theme}
              onTheme={setTheme}
              lang={lang}
              onLang={setLang}
              previewEnabled={previewEnabled}
              onPreview={setPreviewEnabled}
              docks={state.docks?.docks ?? []}
              onDock={(id, visible) => {
                void run('dock.update', { id, visible });
              }}
              onDocks={() => openDocks()}
              onHotkeys={openHotkeys}
              onStats={() => {
                void run('panel.open', { panel: 'stats', title: `${translate(lang, 'b4.stats.title')} — Onframe`, ...storedStatsRect() });
              }}
              onDockBack={(id) => void run('dock.update', { id, floating: false })}
              onInstances={() => setDialog('instances')}
              onScripts={() => setDialog('scripts')}
              onMissingFiles={() => setDialog('missing')}
              onRemote={() => setDialog('remote')}
              onPlugins={() => setDialog('plugins')}
              onSwitcher={() => setDialog('switcher')}
              onVirtualCamera={() => setDialog('vcam')}
              onCollab={() => setCollabOpen(true)}
              onScreenshot={() => setDialog('screenshot')}
              onProjector={() => setDialog('projector')}
              onCustomOutput={() => setDialog('custom')}
              onDiagExport={() => setDialog('diag')}
              instance={state.info?.instance}
              safeMode={state.info?.safeMode}
              onLog={() => setDialog('log')}
              onObsImport={() => setDialog('obsImport')}
              onWizard={() => setDialog('wizard')}
              onGuide={openGuide}
              onResetLayout={() => updateLayout((l) => ({ ...defaultLayout(), floats: [], locked: l.locked }))}
              workspaces={state.config?.items.workspace ?? []}
              activeWorkspaceId={state.config?.activeWorkspaceId}
              onWorkspace={(id) => void switchWorkspace(id)}
              onWorkspaces={() => openConfig('workspace')}
              profiles={state.config?.items.profile ?? []}
              activeProfileId={state.config?.activeProfileId}
              live={live}
              onProfile={(id) => void run('profile.apply', { id })}
              collections={state.config?.items.sceneCollection ?? []}
              activeCollectionId={(state.config?.items.profile.find((p) => p.id === state.config?.activeProfileId) as ProfileDoc | undefined)?.sceneCollectionId}
              onCollection={(id) => void run('config.update', { kind: 'profile', id: state.config?.activeProfileId, data: { sceneCollectionId: id } })}
            >
              {TestLayer && (
                <Suspense fallback={null}>
                  <TestLayer slot="topbar" onHotkeys={setHotkeyBindings} />
                </Suspense>
              )}
            </TopBar>
          )}
          {state.host === 'no_host' ? (
            <div className="nohost">{translate(lang, 'host.none')}</div>
          ) : (
            <div className="app-body">{WINDOW_PANEL === 'stats' ? <StatsView /> : WINDOW_PANEL ? <WindowPanel panel={WINDOW_PANEL} /> : <DockWorkspace />}</div>
          )}
          {WINDOW_PANEL !== 'stats' && <StatusBar />}
          {dialog === 'settings' && (
            <SettingsDialog onClose={() => setDialog(null)} theme={theme} onTheme={setTheme} lang={lang} onLang={setLang} onObsImport={() => setDialog('obsImport')} />
          )}
          {dialog === 'update' && <UpdateDialog onClose={() => setDialog(null)} />}
          {!WINDOW_PANEL && crash && dialog === null && <CrashNoticeDialog info={crash} onClose={() => setCrash(null)} />}
          {dialog === 'about' && <AboutDialog onClose={() => setDialog(null)} />}
          {dialog === 'config' && <ConfigManager initial={configInitial} onClose={() => setDialog(null)} onWorkspace={applyWorkspace} />}
          {dialog === 'channelAdd' && <ChannelAddDialog
              onClose={() => {
                setSuggestedPlatform(undefined);
                setDialog(null);
              }}
              defaults={suggestedPlatform ? { ...channelDefaults, platformId: suggestedPlatform } : channelDefaults}
            />}
          {dialog === 'welcome' && !WINDOW_PANEL && <WelcomeDialog onChoose={onWelcome} />}
          {dialog === 'wizard' && (
            <SetupWizard
              onClose={() => setDialog(onboarding === 'pending' ? 'welcome' : null)}
              onDone={({ channel, openChannel }) => {
                if (channel) {
                  const { platformId, ...kept } = channel;
                  setChannelDefaults(kept);
                  setSuggestedPlatform(platformId);
                  window.localStorage.setItem(CHANNEL_DEFAULTS_KEY, JSON.stringify(kept));
                }
                if (onboarding === 'pending' || onboarding === 'later') finishOnboarding('done');
                setDialog(openChannel ? 'channelAdd' : null);
                startGuideAfterDialogs();
              }}
            />
          )}
          {dialog === 'preflight' && <PreflightDialog onClose={() => setDialog(null)} />}
          {dialog === 'recordings' && <RecordingFilesDialog onClose={() => setDialog(null)} />}
          {dialog === 'docks' && <DockManager initial={dockInitial} onClose={() => setDialog(null)} />}
          {dialog === 'obsImport' && <ObsImportDialog autoPreview={obsAutoPreview} onHotkeys={setHotkeyBindings} onClose={() => setDialog(null)} />}
          {dialog === 'instances' && <InstanceDialog onClose={() => setDialog(null)} />}
          {dialog === 'vcam' && <VirtualCameraDialog onClose={() => setDialog(null)} />}
          {dialog === 'screenshot' && <ScreenshotDialog onClose={() => setDialog(null)} />}
          {dialog === 'custom' && <CustomOutputDialog onClose={() => setDialog(null)} />}
          {dialog === 'log' && <LogDialog onClose={() => setDialog(null)} />}
          {dialog === 'projector' && <ProjectorDialog onClose={() => setDialog(null)} />}
          {dialog === 'diag' && <DiagExportDialog onClose={() => setDialog(null)} />}
          {dialog === 'plugins' && <PluginsDialog onClose={() => setDialog(null)} />}
          {dialog === 'switcher' && <SceneSwitcherDialog onClose={() => setDialog(null)} />}
          {dialog === 'remote' && <RemoteControlDialog onClose={() => setDialog(null)} />}
          {dialog === 'scripts' && <ScriptsDialog onClose={() => setDialog(null)} />}
          {dialog === 'missing' && <MissingFilesDialog onClose={() => setDialog(null)} />}
          {dialog === 'hotkeys' && <HotkeyDialog onClose={() => setDialog(null)} onSaved={(h) => setHotkeyBindings(h.bindings)} />}
          <DockBoundsSync />
          {transformTarget && (
            <TransformPanel
              key={`${transformTarget.sceneId}/${transformTarget.itemId}`}
              sceneId={transformTarget.sceneId}
              itemId={transformTarget.itemId}
              onClose={() => setTransformTarget(null)}
            />
          )}
          {editing && <PropertiesPanel key={editing.sourceId} sourceId={editing.sourceId} created={editing.created} onClose={() => setEditing(null)} />}
          {filtersFor && <FilterPanel key={filtersFor} sourceId={filtersFor} onClose={() => setFiltersFor(null)} />}
          {collabOpen && (
            <Suspense fallback={null}>
              <CollabPanel onClose={() => setCollabOpen(false)} />
            </Suspense>
          )}
          {collabUsed && (
            <Suspense fallback={null}>
              <CollabSound />
            </Suspense>
          )}
          {advancedAudio && <AudioAdvancedDialog focus={advancedAudio.focus} onClose={() => setAdvancedAudio(null)} />}
          {TestLayer && !WINDOW_PANEL && (
            <Suspense fallback={null}>
              <TestLayer slot="main" onHotkeys={setHotkeyBindings} />
            </Suspense>
          )}
          {guideVisible && !WINDOW_PANEL && <FeatureGuide onClose={closeGuide} />}
          {TestLayer && WINDOW_PANEL && WINDOW_PANEL !== 'stats' && (
            <Suspense fallback={null}>
              <TestLayer slot="window" panel={WINDOW_PANEL} onHotkeys={setHotkeyBindings} />
            </Suspense>
          )}
          {!WINDOW_PANEL && <CloseDialog />}
          {!WINDOW_PANEL && <ShutdownOverlay />}
        </div>
        </DockContext.Provider>
      </AppContext.Provider>
    </LangContext.Provider>
  );
}
