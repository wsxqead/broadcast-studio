import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { clipRects, PREVIEW_POINTER_DOWN, useOcclusions } from '../app/occlusion';
import { useT } from '../i18n';
import { Button } from './ui/Button';
import { ContextMenu, type MenuItem } from './ui/Menu';
import { Panel } from './ui/Panel';
import { Tooltip } from './ui/Tooltip';

/**
 * Reserves the rectangle where the native GPU preview window is placed.
 * The video is never sent to JavaScript: only this rectangle goes to the
 * host (CSS pixels; the host converts to physical pixels), together with
 * the rectangles of open menus/tooltips that overlap it (occlusions: cut out
 * of the native window so the HTML stays visible, docs/25).
 */
export function PreviewArea() {
  const { bridge, state, overlayOpen, previewEnabled, setPreviewEnabled, run } = useApp();
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const occlusions = useOcclusions();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const visible = state.engineReady && !overlayOpen && !state.shutdown && previewEnabled;

  useEffect(() => {
    const el = ref.current;
    if (!el || !bridge.connected) return;
    let frame = 0;
    let last = '';
    const send = () => {
      frame = 0;
      const r = el.getBoundingClientRect();
      const bounds = { x: r.left, y: r.top, width: r.width, height: r.height };
      const params = { ...bounds, visible, occlusions: visible ? clipRects(occlusions, bounds) : [] };
      const key = JSON.stringify(params);
      if (key === last) return;
      last = key;
      bridge.request('preview.setBounds', params).catch(() => {
        last = ''; // retry on the next layout change
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(send);
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    window.addEventListener('resize', schedule);
    // Occlusion changes are sent at once (not on the next frame) so a menu
    // is uncovered as early as possible.
    send();
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [bridge, visible, occlusions]);

  // Presses on the native preview: close open menus; right button opens the
  // preview menu where it was clicked.
  useEffect(
    () =>
      bridge.on('preview.pointer', (p) => {
        if (p.kind === 'down') window.dispatchEvent(new Event(PREVIEW_POINTER_DOWN));
        if (p.kind === 'up' && p.button === 2 && ref.current) {
          const r = ref.current.getBoundingClientRect();
          setMenu({ x: r.left + p.viewX, y: r.top + p.viewY });
        }
      }),
    [bridge],
  );

  const scenes = state.scenes;
  const items: MenuItem[] = [
    ...(scenes?.scenes ?? []).map((s) => ({
      label: s.name,
      checked: s.id === scenes?.currentSceneId, // read back from the engine
      disabled: !state.engineReady,
      onSelect: () => void run('scene.select', { sceneId: s.id }),
    })),
    {
      label: previewEnabled ? t('preview.disable') : t('preview.enable'),
      separator: true,
      onSelect: () => setPreviewEnabled(!previewEnabled),
    },
  ];

  const v = state.video;
  const fps = state.stats?.activeFps;
  return (
    <Panel
      title={t('preview.title')}
      className="area-preview"
      bodyClassName="preview__body"
      actions={
        <Tooltip text={t('preview.infoHint')}>
          <span className="small muted mono">
            {v ? `${t('preview.resolution')} ${v.baseWidth}×${v.baseHeight}` : ''}
            {fps !== undefined ? ` · ${t('preview.fps')} ${fps.toFixed(1)}` : ''}
          </span>
        </Tooltip>
      }
    >
      <div
        ref={ref}
        className="preview__slot"
        data-testid="preview-slot"
        onContextMenu={(e) => {
          // Only reached where the native preview is not shown (hidden/off).
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
      >
        {!visible && (
          <div className="preview__placeholder small muted">
            {!state.engineReady ? (
              t('engine.starting')
            ) : overlayOpen ? (
              t('preview.hiddenForOverlay')
            ) : !previewEnabled ? (
              <div className="preview__off">
                <span>{t('preview.off')}</span>
                <Button small onClick={() => setPreviewEnabled(true)}>
                  {t('preview.enable')}
                </Button>
              </div>
            ) : (
              ''
            )}
          </div>
        )}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </Panel>
  );
}
