import { Fragment, type CSSProperties, type ReactNode } from 'react';
import { type LayoutKey, type LayoutPrefs } from '../app/layoutPrefs';
import { useT } from '../i18n';
import { AudioMixer } from './AudioMixer';
import { ChannelRail } from './ChannelRail';
import { ControlPanel } from './ControlPanel';
import { PreviewArea } from './PreviewArea';
import { ScenePanel } from './ScenePanel';
import { SourcePanel } from './SourcePanel';
import { Splitter, type DragStart } from './ui/Splitter';

export type PanelKey = 'scenes' | 'sources' | 'mixer';
const HIDE_KEY: Record<PanelKey, LayoutKey> = { scenes: 'hideScenes', sources: 'hideSources', mixer: 'hideMixer' };

/** Which of the three togglable bottom panels are shown (absent preference = shown). */
export function panelsShown(prefs: LayoutPrefs): Record<PanelKey, boolean> {
  return { scenes: !prefs.hideScenes, sources: !prefs.hideSources, mixer: !prefs.hideMixer };
}
export function panelHideKey(key: PanelKey): LayoutKey {
  return HIDE_KEY[key];
}

/** Size of a panel of the layout that contains `handle`. */
function measure(handle: HTMLElement, selector: string, axis: 'width' | 'height'): number {
  const el = handle.closest('.layout')?.querySelector<HTMLElement>(selector);
  return el ? el.getBoundingClientRect()[axis] : 0;
}

/**
 * Workspace (Phase 14), top to bottom: wide preview; a row of panels (scenes |
 * sources | audio mixer | broadcast controls). The channel rail is the narrow
 * column on the left. Sizes come from the design tokens unless the user dragged
 * a splitter (LayoutPrefs); the three left panels can be hidden from the rail.
 * Layout only: no engine or state logic here.
 */
export function Workspace({
  prefs,
  onPref,
}: {
  prefs: LayoutPrefs;
  onPref: (key: LayoutKey, value: number | undefined) => void;
}) {
  const t = useT();
  const shown = panelsShown(prefs);

  const px =
    (key: LayoutKey, selector: string, axis: 'width' | 'height', sign: 1 | -1): DragStart =>
    (handle) => {
      const start = measure(handle, selector, axis);
      return (d) => onPref(key, start + sign * d);
    };

  const style = {
    ...(prefs.scenesW !== undefined && { '--layout-scenes': `${prefs.scenesW}px` }),
    ...(prefs.sourcesW !== undefined && { '--layout-sources': `${prefs.sourcesW}px` }),
    ...(prefs.controlsW !== undefined && { '--layout-controls': `${prefs.controlsW}px` }),
    ...(prefs.bottom !== undefined && { '--layout-bottom': `${prefs.bottom}px` }),
  } as CSSProperties;

  // Visible panels in order; a splitter between two neighbours resizes the left one,
  // or the controls panel when it is the right one (the mixer takes the remaining width).
  const items: { key: PanelKey | 'controls'; node: ReactNode }[] = [];
  if (shown.scenes) items.push({ key: 'scenes', node: <ScenePanel key="scenes" /> });
  if (shown.sources) items.push({ key: 'sources', node: <SourcePanel key="sources" /> });
  if (shown.mixer) items.push({ key: 'mixer', node: <AudioMixer key="mixer" /> });
  items.push({ key: 'controls', node: <ControlPanel key="controls" /> });

  const splitterFor = (a: string, b: string): { drag: DragStart; reset: () => void; label: string } | null => {
    if (a === 'scenes') return { drag: px('scenesW', '.area-scenes', 'width', 1), reset: () => onPref('scenesW', undefined), label: t('layout.resizeScenes') };
    if (a === 'sources') return { drag: px('sourcesW', '.area-sources', 'width', 1), reset: () => onPref('sourcesW', undefined), label: t('layout.resizeSources') };
    if (b === 'controls') return { drag: px('controlsW', '.area-controls', 'width', -1), reset: () => onPref('controlsW', undefined), label: t('layout.resizeControls') };
    return null;
  };

  return (
    <main className="layout" style={style}>
      <ChannelRail
        shown={shown}
        onTogglePanel={(k) => onPref(HIDE_KEY[k], shown[k] ? 1 : undefined)}
      />
      <PreviewArea />
      <Splitter
        orientation="horizontal"
        label={t('layout.resizeBottom')}
        className="area-h1"
        onDragStart={px('bottom', '.area-dock', 'height', -1)}
        onReset={() => onPref('bottom', undefined)}
      />
      <div className="area-dock" data-testid="panel-row">
        {items.map((it, i) => {
          const next = items[i + 1];
          const sp = next ? splitterFor(it.key, next.key) : null;
          return (
            <Fragment key={it.key}>
              {it.node}
              {next && (sp ? <Splitter orientation="vertical" label={sp.label} className="dock-splitter" onDragStart={sp.drag} onReset={sp.reset} /> : <span className="dock-gap" aria-hidden="true" />)}
            </Fragment>
          );
        })}
      </div>
    </main>
  );
}
