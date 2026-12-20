import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { bridge } from './app/bridgeInstance';
import { AppContext, type AppContextValue } from './app/context';
import { ConfigManager } from './components/ConfigManager';
import { ConfigTest } from './components/ConfigTest';
import { PlatformTest } from './components/PlatformTest';
import { Dialog } from './components/ui/Dialog';
import { AboutDialog, CloseDialog, SettingsDialog, ShutdownOverlay } from './components/Dialogs';
import { StatusBar } from './components/StatusBar';
import { OverlayTest } from './components/OverlayTest';
import { PropertiesPanel } from './components/PropertiesPanel';
import { FilterPanel } from './components/FilterPanel';
import { AudioAdvancedDialog } from './components/AudioAdvancedDialog';
import { AudioTest } from './components/AudioTest';
import { TransformPanel } from './components/TransformPanel';
import { SceneTest } from './components/SceneTest';
import { ObsImportTest } from './components/ObsImportTest';
import { StudioTest } from './components/StudioTest';
import { IntegrationTest } from './components/IntegrationTest';
import { ProfileTest } from './components/ProfileTest';
import { EditorTest } from './components/EditorTest';
import { DevShot } from './components/DevShot';
import { DockBoundsSync, DockColumn, columnDocks } from './components/DockColumn';
import { DockManager } from './components/DockManager';
import { DockTest } from './components/DockTest';
import { HotkeyDialog } from './components/HotkeyDialog';
import { ObsImportDialog } from './components/ObsImportDialog';
import { CrashNoticeDialog, UpdateDialog } from './components/UpdateDialog';
import { Splitter, type DragStart } from './components/ui/Splitter';
import { chordOf, findBinding, isEditableTarget } from './app/hotkeys';
import { useAnyModalOpen } from './app/modal';
import { TopBar, type Theme } from './components/TopBar';
import { Workspace } from './components/Workspace';
import { useLayoutPrefs } from './app/layoutPrefs';
import { LangContext, translate, useT, type Lang } from './i18n';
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
  type EngineState,
  type DockList,
  type EventName,
  type HotkeyAction,
  type HotkeyBinding,
  type HotkeyState,
  type WorkspaceData,
} from './protocol/types';
import { setLevels } from './state/levels';
import { activeOutputCount, initialState, reducer } from './state/store';

// Diagnostics (dev server only): ?keepPreview=1 keeps the native preview
// visible under dialogs, to observe the airspace limit.
const query = new URLSearchParams(window.location.search);
const keepPreviewUnderDialogs = query.get('keepPreview') === '1';
// ?pingTest=N: measures N sequential diag.ping round trips (W-2) and shows p50/p99.
const pingTestCount = Number(query.get('pingTest') ?? 0);
// ?overlayTest=1: floating UI test strip in the top bar (docs/25).
const overlayTest = query.get('overlayTest') === '1';
// ?configTest=1|2: Phase 5.1 settings scenario through the real host (components/ConfigTest.tsx).
const configTest = Number(query.get('configTest') ?? 0);
// ?platformTest=1|2: Phase 6 platform adapter scenario through the real host (components/PlatformTest.tsx).
const platformTest = Number(query.get('platformTest') ?? 0);
// ?sceneTest=1|2: Phase 5.2 scene/source scenario through the real host (components/SceneTest.tsx).
const sceneTest = Number(query.get('sceneTest') ?? 0);
// ?studioTest=1|2: Phase 6.1 studio mode scenario through the real host (components/StudioTest.tsx).
const studioTest = Number(query.get('studioTest') ?? 0);
// ?obsImportTest=1|2&obsDir=...: Phase 6.2 OBS import scenario on a synthetic OBS folder (components/ObsImportTest.tsx).
const obsImportTest = Number(query.get('obsImportTest') ?? 0);
// ?editorTest=1|2: Phase 5.3 preview editor scenario through the real host (components/EditorTest.tsx).
const editorTest = Number(query.get('editorTest') ?? 0);
// ?audioTest=1|2: Phase 5.4 audio + recording scenario through the real host (components/AudioTest.tsx).
const audioTest = Number(query.get('audioTest') ?? 0);
// ?dockTest=1|2: Phase 5.5 docks, video filters, transitions, shortcuts (components/DockTest.tsx).
const dockTest = Number(query.get('dockTest') ?? 0);
// ?integrationTest=1|2 (&minutes=N): Phase 5.6 output integration / soak (components/IntegrationTest.tsx).
const integrationTest = Number(query.get('integrationTest') ?? 0);
const integrationMinutes = Number(query.get('minutes') ?? 60);
// ?profileTest=1|2: Phase 5.6 profile A/B scenario (components/ProfileTest.tsx).
const profileTest = Number(query.get('profileTest') ?? 0);
// ?shot=...: opens one UI state for window captures (components/DevShot.tsx).
const devShot = query.get('shot') ?? '';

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
  const [lang, setLang] = useState<Lang>(() => stored('ui.lang', 'ko', ['ko', 'en'] as const));
  const [dialog, setDialog] = useState<'settings' | 'about' | 'config' | 'docks' | 'hotkeys' | 'obsImport' | 'update' | null>(null);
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
  const [advancedAudio, setAdvancedAudio] = useState<{ focus?: string } | null>(null);
  // Preview editor options from the host workspace, applied once the engine is ready (Phase 5.3).
  const [editorPrefs, setEditorPrefs] = useState<{ mode?: EditorMode; snap?: boolean } | null>(null);
  const editorPrefsApplied = useRef(false);
  const anyModal = useAnyModalOpen();
  const layout = useLayoutPrefs();
  const { replace: replaceLayout } = layout;

  useEffect(() => {
    window.localStorage.setItem('ui.preview', previewEnabled ? 'on' : 'off');
  }, [previewEnabled]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    window.localStorage.setItem('ui.theme', theme);
  }, [theme]);
  useEffect(() => {
    document.documentElement.lang = lang;
    window.localStorage.setItem('ui.lang', lang);
  }, [lang]);
  useEffect(() => {
    if (settingsLoaded.current) void bridge.request('settings.set', { theme, language: lang }).catch(() => undefined);
  }, [theme, lang]);
  useEffect(() => {
    if (!workspaceLoaded.current) return undefined;
    const editor = editorPrefsApplied.current && state.editor ? { previewEditMode: state.editor.mode, previewSnap: state.editor.snap } : {};
    const timer = window.setTimeout(() => {
      void bridge.request('workspace.save', { layout: layout.prefs, previewEnabled, ...editor }).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [layout.prefs, previewEnabled, workspaceKick, state.editor?.mode, state.editor?.snap]); // eslint-disable-line react-hooks/exhaustive-deps -- only the editor options matter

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
        if (name === 'engine.ready') {
          void sync();
          setEditing(null); // the scene collection was reloaded (profile change)
          setTransformTarget(null);
          setFiltersFor(null);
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
        if (info.crash) setCrash(info.crash);
        dispatch({ type: 'host', status: 'connected' });
      }),
      sync(),
      bridge.request<ConfigSnapshot>('config.list').then((config) => dispatch({ type: 'config', config })),
      bridge.request<AppSettings>('settings.get').then((s) => {
        if (s.theme === 'dark' || s.theme === 'light') setTheme(s.theme);
        if (s.language === 'ko' || s.language === 'en') setLang(s.language);
        settingsLoaded.current = true;
      }),
      bridge.request<DockList>('dock.list').then((docks) => dispatch({ type: 'docks', docks })),
      bridge.request<HotkeyState>('hotkey.get').then((h) => setHotkeyBindings(h.bindings)),
      bridge.request<WorkspaceData>('workspace.get').then((w) => {
        if (!w.fresh) {
          replaceLayout(w.layout ?? {});
          setPreviewEnabled(w.previewEnabled ?? true);
        }
        setEditorPrefs({ mode: w.previewEditMode, snap: w.previewSnap });
        setEditorPrefs({ mode: w.previewEditMode, snap: w.previewSnap });
        workspaceLoaded.current = true;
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
  }, [sync, replaceLayout]);

  const run = useCallback(
    async (cmd: Command, params: Record<string, unknown> = {}) => {
      try {
        await bridge.request(cmd, params);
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
  const openHotkeys = useCallback(() => setDialog('hotkeys'), []);
  const openUpdate = useCallback(() => setDialog('update'), []);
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
  const openDocks = useCallback((id?: string) => {
    setDockInitial(id);
    setDialog('docks');
  }, []);
  // Another workspace became active (layout, preview switch; the host reloads its docks).
  const applyWorkspace = useCallback(
    (w: WorkspaceData) => {
      replaceLayout(w.layout ?? {});
      setPreviewEnabled(w.previewEnabled ?? true);
    },
    [replaceLayout],
  );
  const ctx: AppContextValue = useMemo(
    () => ({
      bridge,
      state,
      dispatch,
      run,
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
    }),
    [state, run, overlayOpen, previewEnabled, openConfig, editSource, editTransform, openAudioAdvanced, openFilters, openDocks, openHotkeys, openUpdate],
  );

  // Phase 5.5: keyboard shortcut actions are existing commands. Local chords
  // are matched here (never while typing, in a dialog or with a key held
  // down); global ones and keys pressed on the native preview arrive as
  // hotkey.triggered. Keys typed in a browser dock never reach either.
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);
  const runHotkey = useCallback(
    (action: HotkeyAction, arg: string | undefined) => {
      const s = stateRef.current;
      if (!s.engineReady || s.shutdown) return;
      const label = translate(lang, `hotkeys.a.${action}`);
      dispatch({ type: 'notice', level: 'info', text: translate(lang, 'hotkeys.ran', { action: label }), at: Date.now() });
      switch (action) {
        case 'stream.start':
          void run('output.startAll');
          break;
        case 'stream.stop':
          void run('output.stopAll');
          break;
        case 'record.start':
          void run('recording.start');
          break;
        case 'record.stop':
          void run('recording.stop');
          break;
        case 'scene.select':
          if (arg) void run('scene.select', { sceneId: arg });
          break;
        case 'audio.toggleMute': {
          const ch = s.audio.find((c) => c.id === arg);
          if (ch) void run('audio.setMuted', { id: ch.id, muted: !ch.muted });
          break;
        }
        case 'preview.toggle':
          setPreviewEnabled((on) => !on);
          break;
        case 'studio.toggle':
          void run('studio.set', { enabled: !s.scenes?.studio?.enabled });
          break;
        case 'studio.transition':
          void run('studio.transition');
          break;
      }
    },
    [lang, run],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || overlayOpen || isEditableTarget(e.target)) return;
      const chord = chordOf(e);
      const b = chord && findBinding(hotkeyBindings, chord);
      if (!b) return;
      e.preventDefault();
      runHotkey(b.action, b.arg);
    };
    window.addEventListener('keydown', onKey);
    const off = bridge.on('hotkey.triggered', (d) => runHotkey(d.action, d.arg || undefined));
    return () => {
      window.removeEventListener('keydown', onKey);
      off();
    };
  }, [hotkeyBindings, overlayOpen, runHotkey]);

  // Phase 5.3: editor options saved in the workspace, applied once the engine runs.
  useEffect(() => {
    if (!state.engineReady || !editorPrefs || editorPrefsApplied.current) return;
    const params: Record<string, unknown> = {};
    if (editorPrefs.mode) params.mode = editorPrefs.mode;
    if (editorPrefs.snap !== undefined) params.snap = editorPrefs.snap;
    const done = () => {
      editorPrefsApplied.current = true;
    };
    if (Object.keys(params).length === 0) done();
    else void bridge.request('editor.set', params).then(done, done);
  }, [state.engineReady, editorPrefs]);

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
        <div className="app">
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
            onDock={(id, visible) => void run('dock.update', { id, visible })}
            onDocks={() => openDocks()}
            onHotkeys={openHotkeys}
            onObsImport={() => setDialog('obsImport')}
            onResetLayout={layout.reset}
            profiles={state.config?.items.profile ?? []}
            activeProfileId={state.config?.activeProfileId}
            live={live}
            onProfile={(id) => void run('profile.apply', { id })}
          >
            {overlayTest && <OverlayTest />}
          </TopBar>
          {state.host === 'no_host' ? (
            <div className="nohost">{translate(lang, 'host.none')}</div>
          ) : (
            <AppBody
              prefs={layout.prefs}
              onPref={layout.update}
              docks={state.docks?.docks ?? []}
              onManage={openDocks}
              workspace={<Workspace prefs={layout.prefs} onPref={layout.update} onOpenSettings={() => setDialog('settings')} />}
            />
          )}
          <StatusBar />
          {dialog === 'settings' && <SettingsDialog onClose={() => setDialog(null)} />}
          {dialog === 'update' && <UpdateDialog onClose={() => setDialog(null)} />}
          {crash && dialog === null && <CrashNoticeDialog info={crash} onClose={() => setCrash(null)} />}
          {dialog === 'about' && <AboutDialog onClose={() => setDialog(null)} />}
          {dialog === 'config' && <ConfigManager initial={configInitial} onClose={() => setDialog(null)} onWorkspace={applyWorkspace} />}
          {dialog === 'docks' && <DockManager initial={dockInitial} onClose={() => setDialog(null)} />}
          {dialog === 'obsImport' && <ObsImportDialog autoPreview={obsAutoPreview} onClose={() => setDialog(null)} />}
          {dialog === 'hotkeys' && <HotkeyDialog onClose={() => setDialog(null)} onSaved={(h) => setHotkeyBindings(h.bindings)} />}
          <DockBoundsSync />
          {dockTest > 0 && state.engineReady && <DockTest mode={dockTest} onHotkeys={setHotkeyBindings} />}
          {platformTest > 0 && state.engineReady && state.config && (
            <Dialog title="platformTest" actions={null}>
              <PlatformTest mode={platformTest} />
            </Dialog>
          )}
          {configTest > 0 && state.engineReady && state.config && (
            <Dialog title="configTest" actions={null}>
              <ConfigTest mode={configTest} />
            </Dialog>
          )}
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
          {advancedAudio && <AudioAdvancedDialog focus={advancedAudio.focus} onClose={() => setAdvancedAudio(null)} />}
          {audioTest > 0 && state.engineReady && <AudioTest mode={audioTest} />}
          {sceneTest > 0 && state.engineReady && <SceneTest mode={sceneTest} />}
          {studioTest > 0 && state.engineReady && <StudioTest mode={studioTest} />}
          {obsImportTest > 0 && state.engineReady && <ObsImportTest mode={obsImportTest} />}
          {editorTest > 0 && state.engineReady && <EditorTest mode={editorTest} />}
          {integrationTest > 0 && state.engineReady && <IntegrationTest mode={integrationTest} minutes={integrationMinutes} />}
          {profileTest > 0 && state.engineReady && <ProfileTest mode={profileTest} />}
          {devShot && <DevShot shot={devShot} />}
          <CloseDialog />
          <ShutdownOverlay />
        </div>
      </AppContext.Provider>
    </LangContext.Provider>
  );
}

/**
 * The workspace with the browser dock columns at its sides (Phase 5.5).
 * Column widths are workspace layout values; a column exists only while it
 * shows a dock.
 */
function AppBody({
  prefs,
  onPref,
  docks,
  onManage,
  workspace,
}: {
  prefs: ReturnType<typeof useLayoutPrefs>['prefs'];
  onPref: ReturnType<typeof useLayoutPrefs>['update'];
  docks: DockList['docks'];
  onManage: (id?: string) => void;
  workspace: React.ReactNode;
}) {
  const t = useT();
  const left = columnDocks(docks, 'left').length > 0;
  const right = columnDocks(docks, 'right').length > 0;
  // Floating panels (properties, filters) open left of the right dock column.
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const col = bodyRef.current?.querySelector<HTMLElement>('.dock-column--right');
    if (!col) {
      root.style.removeProperty('--dock-right-space');
      return undefined;
    }
    const ro = new ResizeObserver(() => root.style.setProperty('--dock-right-space', `${col.getBoundingClientRect().width}px`));
    ro.observe(col);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--dock-right-space');
    };
  }, [right]);
  const width =
    (key: 'dockLeft' | 'dockRight', sign: 1 | -1): DragStart =>
    (handle) => {
      const col = handle.parentElement?.querySelector<HTMLElement>(`.dock-column--${key === 'dockLeft' ? 'left' : 'right'}`);
      const start = col?.getBoundingClientRect().width ?? 0;
      return (d) => onPref(key, start + sign * d);
    };
  const style = {
    ...(prefs.dockLeft !== undefined && { '--dock-left': `${prefs.dockLeft}px` }),
    ...(prefs.dockRight !== undefined && { '--dock-right': `${prefs.dockRight}px` }),
  } as React.CSSProperties;
  return (
    <div className="app-body" style={style} ref={bodyRef}>
      {left && <DockColumn side="left" onManage={onManage} />}
      {left && <Splitter orientation="vertical" label={t('docks.resizeColumn')} onDragStart={width('dockLeft', 1)} onReset={() => onPref('dockLeft', undefined)} />}
      <div className="workspace-host">{workspace}</div>
      {right && <Splitter orientation="vertical" label={t('docks.resizeColumn')} onDragStart={width('dockRight', -1)} onReset={() => onPref('dockRight', undefined)} />}
      {right && <DockColumn side="right" onManage={onManage} />}
    </div>
  );
}

