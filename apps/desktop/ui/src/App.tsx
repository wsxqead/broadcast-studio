import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { bridge } from './app/bridgeInstance';
import { AppContext, type AppContextValue } from './app/context';
import { ConfigManager } from './components/ConfigManager';
import { ConfigTest } from './components/ConfigTest';
import { Dialog } from './components/ui/Dialog';
import { AboutDialog, CloseDialog, SettingsDialog, ShutdownOverlay } from './components/Dialogs';
import { StatusBar } from './components/StatusBar';
import { OverlayTest } from './components/OverlayTest';
import { PropertiesPanel } from './components/PropertiesPanel';
import { SceneTest } from './components/SceneTest';
import { DevShot } from './components/DevShot';
import { useAnyModalOpen } from './app/modal';
import { TopBar, type Theme } from './components/TopBar';
import { Workspace } from './components/Workspace';
import { useLayoutPrefs } from './app/layoutPrefs';
import { LangContext, translate, type Lang } from './i18n';
import { describeError } from './app/errors';
import { BridgeError } from './protocol/bridge';
import {
  EVENTS,
  type AppInfo,
  type AppSettings,
  type Command,
  type ConfigKind,
  type ConfigSnapshot,
  type EngineState,
  type EventName,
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
// ?sceneTest=1|2: Phase 5.2 scene/source scenario through the real host (components/SceneTest.tsx).
const sceneTest = Number(query.get('sceneTest') ?? 0);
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
  const [dialog, setDialog] = useState<'settings' | 'about' | 'config' | null>(null);
  const [configInitial, setConfigInitial] = useState<{ kind: ConfigKind; id?: string } | undefined>(undefined);
  // Host settings are the truth (Phase 5.1); localStorage only paints the first frame.
  const settingsLoaded = useRef(false);
  const workspaceLoaded = useRef(false);
  const [workspaceKick, setWorkspaceKick] = useState(0);
  const [previewEnabled, setPreviewEnabled] = useState(() => window.localStorage.getItem('ui.preview') !== 'off');
  const [editing, setEditing] = useState<{ sourceId: string; created?: { sceneId: string; itemId: number } } | null>(null);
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
    const timer = window.setTimeout(() => {
      void bridge.request('workspace.save', { layout: layout.prefs, previewEnabled }).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(timer);
  }, [layout.prefs, previewEnabled, workspaceKick]);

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
        dispatch({ type: 'host', status: 'connected' });
      }),
      sync(),
      bridge.request<ConfigSnapshot>('config.list').then((config) => dispatch({ type: 'config', config })),
      bridge.request<AppSettings>('settings.get').then((s) => {
        if (s.theme === 'dark' || s.theme === 'light') setTheme(s.theme);
        if (s.language === 'ko' || s.language === 'en') setLang(s.language);
        settingsLoaded.current = true;
      }),
      bridge.request<WorkspaceData>('workspace.get').then((w) => {
        if (!w.fresh) {
          replaceLayout(w.layout ?? {});
          setPreviewEnabled(w.previewEnabled ?? true);
        }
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
    !keepPreviewUnderDialogs && (dialog !== null || anyModal || state.closeRequest !== null || state.shutdown !== null || configTest > 0);
  const openConfig = useCallback((kind: ConfigKind, id?: string) => {
    setConfigInitial({ kind, id });
    setDialog('config');
  }, []);
  const editSource = useCallback((sourceId: string, created?: { sceneId: string; itemId: number }) => setEditing({ sourceId, created }), []);
  const ctx: AppContextValue = useMemo(
    () => ({ bridge, state, dispatch, run, overlayOpen, previewEnabled, setPreviewEnabled, openConfig, editSource }),
    [state, run, overlayOpen, previewEnabled, openConfig, editSource],
  );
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
            onQuit={() => void run('app.quit', { confirmed: false })}
            theme={theme}
            onTheme={setTheme}
            lang={lang}
            onLang={setLang}
            previewEnabled={previewEnabled}
            onPreview={setPreviewEnabled}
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
            <Workspace prefs={layout.prefs} onPref={layout.update} onOpenSettings={() => setDialog('settings')} />
          )}
          <StatusBar />
          {dialog === 'settings' && <SettingsDialog onClose={() => setDialog(null)} />}
          {dialog === 'about' && <AboutDialog onClose={() => setDialog(null)} />}
          {dialog === 'config' && <ConfigManager initial={configInitial} onClose={() => setDialog(null)} />}
          {configTest > 0 && state.engineReady && state.config && (
            <Dialog title="configTest" actions={null}>
              <ConfigTest mode={configTest} />
            </Dialog>
          )}
          {editing && <PropertiesPanel key={editing.sourceId} sourceId={editing.sourceId} created={editing.created} onClose={() => setEditing(null)} />}
          {sceneTest > 0 && state.engineReady && <SceneTest mode={sceneTest} />}
          {devShot && <DevShot shot={devShot} />}
          <CloseDialog />
          <ShutdownOverlay />
        </div>
      </AppContext.Provider>
    </LangContext.Provider>
  );
}
