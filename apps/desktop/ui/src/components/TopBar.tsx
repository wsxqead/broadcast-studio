import { useEffect, useState, type ReactNode } from 'react';
import { useApp } from '../app/context';
import type { WindowState } from '../protocol/types';
import { PRODUCT_VERSION } from '../app/product';
import { BrandLockup } from '../brand/BrandMark';
import { PANEL_IDS } from '../app/dockLayout';
import { useDock } from '../app/dockState';
import { useT, type Lang } from '../i18n';
import { panelTitleKey } from './DockWorkspace';
import { Icon } from './ui/Icon';
import type { ConfigDoc, DockInfo } from '../protocol/types';
import { IconButton } from './ui/IconButton';
import { Menu } from './ui/Menu';

export type Theme = 'dark' | 'light';

export function TopBar(props: {
  onSettings: () => void;
  onConfig: () => void;
  profiles: ConfigDoc[];
  activeProfileId?: string;
  /** Streaming or recording: the profile cannot change (the host refuses too). */
  live: boolean;
  onProfile: (id: string) => void;
  /** SCN-07: the scene collections, switched without changing the profile. */
  collections: ConfigDoc[];
  activeCollectionId?: string;
  onCollection: (id: string) => void;
  onQuit: () => void;
  onAbout: () => void;
  onUpdate: () => void;
  theme: Theme;
  onTheme: (t: Theme) => void;
  lang: Lang;
  onLang: (l: Lang) => void;
  previewEnabled: boolean;
  onPreview: (on: boolean) => void;
  onResetLayout: () => void;
  /** Phase 15: workspaces (saved layouts) of the host, switch and manage. */
  workspaces: ConfigDoc[];
  activeWorkspaceId?: string;
  onWorkspace: (id: string) => void;
  onWorkspaces: () => void;
  /** Browser docks (Phase 5.5): show/hide each, open the manager. */
  docks: DockInfo[];
  onDock: (id: string, visible: boolean) => void;
  onDocks: () => void;
  onHotkeys: () => void;
  onStats: () => void;
  onDockBack: (id: string) => void;
  onProjector: () => void;
  onCustomOutput: () => void;
  onInstances: () => void;
  onScripts: () => void;
  onMissingFiles: () => void;
  onRemote: () => void;
  onPlugins: () => void;
  onSwitcher: () => void;
  onVirtualCamera: () => void;
  onCollab: () => void;
  onScreenshot: () => void;
  onDiagExport: () => void;
  onLog: () => void;
  safeMode?: boolean;
  /** WP2: name of this instance (absent = default). */
  instance?: string;
  onObsImport: () => void;
  onWizard: () => void;
  onGuide: () => void;
  mode?: string;
  /** Extra content at the right end (diagnostics). */
  children?: ReactNode;
}) {
  const t = useT();
  const { layout, toggle, update } = useDock();
  const locked = layout.locked;
  const panelShown = (p: (typeof PANEL_IDS)[number]) => !layout.hidden.includes(p);
  const [open, setOpen] = useState<string | null>(null);
  const setter = (name: string) => (o: boolean) => setOpen(o ? name : null);
  const { bridge } = useApp();
  const [win, setWin] = useState<WindowState | null>(null);
  useEffect(() => bridge.on('window.changed', setWin), [bridge]);
  // Read when the menu opens: the settings dialog can change these too.
  useEffect(() => {
    if (open === 'view') void bridge.request<WindowState>('window.get').then(setWin).catch(() => undefined);
  }, [open, bridge]);
  return (
    <header className="topbar">
      <span className="topbar__brand">
        <BrandLockup size={20} />
      </span>
      <span className="topbar__version small muted">
        v{PRODUCT_VERSION} · {t('app.devBuild')}
        {props.mode === 'dev' ? ' · dev server' : ''}
        {props.instance ? <b data-testid="instance-badge"> · {props.instance}</b> : null}
        {props.safeMode ? <b data-testid="safe-mode-badge"> · {t('env.safeMode')}</b> : null}
      </span>
      <nav className="topbar__menus">
        <Menu
          label={t('menu.file')}
          open={open === 'file'}
          onOpenChange={setter('file')}
          items={[
            { label: t('menu.settings'), onSelect: props.onSettings },
            { label: t('cfg.open'), onSelect: props.onConfig },
            { label: t('menu.hotkeys'), onSelect: props.onHotkeys },
            { label: t('menu.projector'), onSelect: props.onProjector },
            { label: t('menu.customOutput'), onSelect: props.onCustomOutput },
            { label: t('menu.instances'), onSelect: props.onInstances },
            { label: t('menu.scripts'), onSelect: props.onScripts },
            { label: t('menu.missing'), onSelect: props.onMissingFiles },
            { label: t('menu.remote'), onSelect: props.onRemote },
            { label: t('menu.plugins'), onSelect: props.onPlugins },
            { label: t('b5.menu.switcher'), onSelect: props.onSwitcher },
            { label: t('menu.vcam'), onSelect: props.onVirtualCamera },
            { label: t('menu.collab'), onSelect: props.onCollab },
            { label: t('menu.screenshot'), onSelect: props.onScreenshot },
            { label: t('menu.obsImport'), onSelect: props.onObsImport, separator: true },
            { label: t('menu.quit'), onSelect: props.onQuit, separator: true },
          ]}
        />
        <Menu
          label={t('menu.view')}
          open={open === 'view'}
          onOpenChange={setter('view')}
          items={[
            { label: t('menu.preview'), checked: props.previewEnabled, onSelect: () => props.onPreview(!props.previewEnabled) },
            ...PANEL_IDS.map((p, i) => ({
              label: t(panelTitleKey(p)),
              checked: panelShown(p),
              disabled: locked,
              separator: i === 0,
              onSelect: () => toggle(p),
            })),
            { label: locked ? t('dock.unlock') : t('dock.lock'), separator: true, onSelect: () => update((l) => ({ ...l, locked: !l.locked })) },
            { label: t('menu.resetLayout'), disabled: locked, onSelect: props.onResetLayout },
            ...props.workspaces.map((w, i) => ({
              label: `${t('dock.workspaces')}: ${w.name}`,
              checked: w.id === props.activeWorkspaceId,
              separator: i === 0,
              onSelect: () => w.id !== props.activeWorkspaceId && props.onWorkspace(w.id),
            })),
            { label: t('dock.workspaces.manage'), onSelect: props.onWorkspaces, separator: props.workspaces.length === 0 },
            { label: t('b4.menu.stats'), separator: true, onSelect: props.onStats },
            { label: t('b4.menu.fullscreen'), checked: !!win?.fullscreen, onSelect: () => void bridge.request('window.fullscreen').catch(() => undefined) },
            {
              label: t('b4.menu.onTop'),
              checked: !!win?.alwaysOnTop,
              onSelect: () => void bridge.request('settings.set', { alwaysOnTop: !win?.alwaysOnTop }).catch(() => undefined),
            },
            { label: t('menu.docks'), separator: true, onSelect: props.onDocks },
            ...props.docks.filter((d) => d.floating && d.visible).map((d) => ({ label: t('b4.menu.dockBack', { name: d.name }), onSelect: () => props.onDockBack(d.id) })),
            ...props.docks.map((d) => ({ label: d.name, checked: d.visible, onSelect: () => props.onDock(d.id, !d.visible) })),
            { label: t('menu.theme.dark'), checked: props.theme === 'dark', separator: true, onSelect: () => props.onTheme('dark') },
            { label: t('menu.theme.light'), checked: props.theme === 'light', onSelect: () => props.onTheme('light') },
            { label: t('menu.lang.ko'), checked: props.lang === 'ko', separator: true, onSelect: () => props.onLang('ko') },
            { label: t('menu.lang.en'), checked: props.lang === 'en', onSelect: () => props.onLang('en') },
          ]}
        />
        <Menu label={t('menu.help')} open={open === 'help'} onOpenChange={setter('help')} items={[{ label: t('menu.guide'), onSelect: props.onGuide }, { label: t('menu.wizard'), onSelect: props.onWizard }, { label: t('menu.update'), onSelect: props.onUpdate, separator: true }, { label: t('menu.log'), onSelect: props.onLog }, { label: t('menu.diag'), onSelect: props.onDiagExport }, { label: t('menu.about'), onSelect: props.onAbout }]} />
      </nav>
      <span className="topbar__spacer" />
      {props.children}
      <div className="profile-switch" data-guide="profile">
        <span className="small muted">{t('profile.label')}</span>
        <Menu
          label={props.profiles.find((p) => p.id === props.activeProfileId)?.name ?? '-'}
          open={open === 'profile'}
          onOpenChange={setter('profile')}
          items={[
            ...props.profiles.map((p) => ({
              label: p.name,
              checked: p.id === props.activeProfileId,
              disabled: props.live && p.id !== props.activeProfileId,
              onSelect: () => p.id !== props.activeProfileId && props.onProfile(p.id),
            })),
            ...props.collections.map((c, i) => ({
              label: `${t('cfg.kind.sceneCollection')}: ${c.name}`,
              checked: c.id === props.activeCollectionId,
              disabled: props.live && c.id !== props.activeCollectionId,
              separator: i === 0,
              onSelect: () => c.id !== props.activeCollectionId && props.onCollection(c.id),
            })),
            { label: t('cfg.open'), separator: true, onSelect: props.onConfig },
          ]}
        />
      </div>
      <div className="topbar__tools" data-guide="tools">
        <IconButton
          icon={props.previewEnabled ? 'eye' : 'eye-off'}
          label={t('tools.preview')}
          active={props.previewEnabled}
          onClick={() => props.onPreview(!props.previewEnabled)}
          data-testid="tool-preview"
        />
        <Menu
          label={<Icon name="panel" size={16} label={t('tools.docks')} />}
          title={t('tools.docks')}
          align="end"
          open={open === 'docks'}
          onOpenChange={setter('docks')}
          items={[
            ...props.docks.map((d) => ({ label: d.name, checked: d.visible, onSelect: () => props.onDock(d.id, !d.visible) })),
            { label: t('menu.docks'), separator: props.docks.length > 0, onSelect: props.onDocks },
          ]}
        />
        <IconButton icon="info" label={t('guide.openTooltip')} onClick={props.onGuide} data-testid="tool-guide" />
        <IconButton icon={props.theme === 'dark' ? 'sun' : 'moon'} label={t('tools.theme')} onClick={() => props.onTheme(props.theme === 'dark' ? 'light' : 'dark')} data-testid="tool-theme" />
        <IconButton icon="settings" label={t('tools.settings')} onClick={props.onSettings} data-testid="tool-settings" />
      </div>
    </header>
  );
}
