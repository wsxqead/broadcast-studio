import { type CSSProperties } from 'react';
import { type LayoutKey, type LayoutPrefs } from '../app/layoutPrefs';
import { useT } from '../i18n';
import { AudioMixer } from './AudioMixer';
import { ChannelRail } from './ChannelRail';
import { PreviewArea } from './PreviewArea';
import { ScenePanel } from './ScenePanel';
import { SourcePanel } from './SourcePanel';
import { Splitter, type DragStart } from './ui/Splitter';

/** Size of a panel of the layout that contains `handle`. */
function measure(handle: HTMLElement, selector: string, axis: 'width' | 'height'): number {
  const el = handle.closest('.layout')?.querySelector<HTMLElement>(selector);
  return el ? el.getBoundingClientRect()[axis] : 0;
}

/**
 * Workspace (Phase 12): scenes/sources | preview over mixer | compact channel
 * rail, with splitters. Broadcast and recording controls live in the top bar. Sizes come from the design tokens unless the user dragged
 * a splitter (LayoutPrefs). Layout only: no engine or state logic here.
 */
export function Workspace({
  prefs,
  onPref,
}: {
  prefs: LayoutPrefs;
  onPref: (key: LayoutKey, value: number | undefined) => void;
}) {
  const t = useT();

  // A drag starts from the panel's current size: start ± distance.
  const px =
    (key: 'left' | 'bottom', selector: string, axis: 'width' | 'height', sign: 1 | -1): DragStart =>
    (handle) => {
      const start = measure(handle, selector, axis);
      return (d) => onPref(key, start + sign * d);
    };
  const split: DragStart = (handle) => {
    const start = measure(handle, '.area-scenes', 'height');
    const total = Math.max(1, start + measure(handle, '.area-sources', 'height'));
    return (d) => onPref('split', (start + d) / total);
  };

  const style = {
    ...(prefs.left !== undefined && { '--layout-left': `${prefs.left}px` }),
    ...(prefs.bottom !== undefined && { '--layout-bottom': `${prefs.bottom}px` }),
    ...(prefs.split !== undefined && { '--layout-split': prefs.split }),
  } as CSSProperties;

  const bottom = { onDragStart: px('bottom', '.area-mixer', 'height', -1), onReset: () => onPref('bottom', undefined) };
  return (
    <main className="layout" style={style}>
      <div className="area-left">
        <ScenePanel />
        <Splitter orientation="horizontal" label={t('layout.splitScenes')} onDragStart={split} onReset={() => onPref('split', undefined)} />
        <SourcePanel />
      </div>
      <Splitter
        orientation="vertical"
        label={t('layout.resizeLeft')}
        className="area-s1"
        onDragStart={px('left', '.area-left', 'width', 1)}
        onReset={() => onPref('left', undefined)}
      />
      <PreviewArea />
      <Splitter orientation="horizontal" label={t('layout.resizeBottom')} className="area-h1" {...bottom} />
      <AudioMixer />
      <ChannelRail />
    </main>
  );
}
