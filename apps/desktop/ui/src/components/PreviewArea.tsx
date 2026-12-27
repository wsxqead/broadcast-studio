import { useCallback, useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { usePanelDragging } from '../app/dockState';
import { clipRects, PREVIEW_POINTER_DOWN, useOcclusions } from '../app/occlusion';
import { useT } from '../i18n';
import { TRANSFORM_ACTIONS, type PreviewScale, type TransformAction } from '../protocol/types';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import { IconButton } from './ui/IconButton';
import { ContextMenu, Menu, type MenuItem } from './ui/Menu';
import { StudioControls, StudioStatus } from './StudioBar';
import { Panel } from './ui/Panel';
import { Tooltip } from './ui/Tooltip';

type EditorOp = 'move' | 'resize' | 'crop' | 'rotate' | 'nudge' | 'transform' | 'group' | 'ungroup' | 'moveToGroup' | 'removeFromGroup' | 'blend' | 'order' | 'sourceAdd' | 'sourceRemove' | 'properties' | 'filter' | 'visibility' | 'itemExtras' | 'sceneRemove';

/**
 * Reserves the rectangle where the native GPU preview window is placed.
 * The video is never sent to JavaScript: only this rectangle goes to the
 * host (CSS pixels; the host converts to physical pixels), together with
 * the rectangles of open menus/tooltips that overlap it (occlusions: cut out
 * of the native window so the HTML stays visible, docs/25).
 */
export function PreviewArea() {
  const { bridge, state, overlayOpen, previewEnabled, setPreviewEnabled, run, editSource, editTransform } = useApp();
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const occlusions = useOcclusions();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // WP2: the native preview can live in its own window; the host is the source of truth.
  const [detached, setDetached] = useState(false);
  const detachedRef = useRef(false);
  useEffect(() => {
    detachedRef.current = detached;
  }, [detached]);
  useEffect(() => bridge.on('preview.detached', (p) => setDetached(p.detached)), [bridge]);
  const showNativeMenu = useRef<() => void>(() => undefined);
  const chosen = useRef<(id: string) => void>(() => undefined);
  const panelDragging = usePanelDragging(); // Phase 15: the preview hides while a panel is dragged (drop markers are HTML)
  const visible = state.engineReady && !overlayOpen && !state.shutdown && previewEnabled && !panelDragging;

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
      bridge
        .request<{ detached?: boolean }>('preview.setBounds', params)
        .then((r) => setDetached(!!r?.detached))
        .catch(() => {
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

  // The panel can be moved, tabbed behind another one or hidden: its native window must not stay behind.
  useEffect(
    () => () => {
      void bridge.request('preview.setBounds', { x: 0, y: 0, width: 1, height: 1, visible: false, occlusions: [] }).catch(() => undefined);
    },
    [bridge],
  );

  // Presses on the native preview: close open menus; right button opens the
  // preview menu where it was clicked.
  useEffect(
    () =>
      bridge.on('preview.pointer', (p) => {
        if (p.kind === 'down') window.dispatchEvent(new Event(PREVIEW_POINTER_DOWN));
        if (p.kind === 'up' && p.button === 2 && detachedRef.current) showNativeMenu.current();
        if (p.kind === 'up' && p.button === 2 && ref.current && !detachedRef.current) {
          const r = ref.current.getBoundingClientRect();
          setMenu({ x: r.left + p.viewX, y: r.top + p.viewY });
        }
      }),
    [bridge],
  );

  // Preview editor (Phase 5.3): the selection is the host's (editor.state).
  const ed = state.editor;
  // The selection is in the program scene, or inside one of its groups (then ed.sceneId is the group).
  const listed = state.sources?.items ?? [];
  const pool = ed && ed.sceneId === state.sources?.sceneId ? listed : (listed.find((i) => i.isGroup && i.sourceId === ed?.sceneId)?.children ?? []);
  const selected = ed ? (pool.find((i) => i.itemId === ed.itemId) ?? null) : null;
  const sceneId = selected && ed ? ed.sceneId : (state.sources?.sceneId ?? '');
  const opLabel = (op: string) =>
    (TRANSFORM_ACTIONS as readonly string[]).includes(op) ? t(`transform.action.${op as TransformAction}`) : t(`editor.op.${op as EditorOp}`);
  const transformItems: MenuItem[] = selected
    ? [
        { label: t('transform.edit'), onSelect: () => editTransform(sceneId, selected.itemId) },
        ...TRANSFORM_ACTIONS.map((a, i) => ({
          label: t(`transform.action.${a}`),
          disabled: selected.locked,
          separator: i === 0,
          onSelect: () => void run('source.transformAction', { sceneId, itemId: selected.itemId, action: a }),
        })),
        {
          label: selected.locked ? t('sources.unlock') : t('sources.lock'),
          separator: true,
          onSelect: () => void run('source.setLocked', { sceneId, itemId: selected.itemId, locked: !selected.locked }),
        },
        { label: t('sources.properties'), disabled: selected.isScene, onSelect: () => editSource(selected.sourceId) },
      ]
    : [];

  const [guidesOpen, setGuidesOpen] = useState(false);
  const [scale, setScale] = useState<PreviewScale>('window');
  const applyScale = useCallback((mode: PreviewScale) => void run('preview.zoom', { mode }).then((ok) => ok && setScale(mode)), [run]);
  // The saved scaling mode comes back once the engine can draw.
  useEffect(() => {
    if (!state.engineReady) return;
    void bridge
      .request<{ previewScale?: PreviewScale }>('workspace.get')
      .then((w) => w.previewScale && w.previewScale !== 'window' && applyScale(w.previewScale))
      .catch(() => undefined);
  }, [state.engineReady, bridge, applyScale]);
  const flag = (key: 'snapScreen' | 'snapCenter' | 'snapSources' | 'safeAreas' | 'spacing', separator = false): MenuItem => ({
    label: t(`editor.${key}`),
    checked: !!ed?.[key],
    separator,
    onSelect: () => void run('editor.set', { [key]: !ed?.[key] }),
  });
  const guideItems: MenuItem[] = [
    flag('snapScreen'),
    flag('snapCenter'),
    flag('snapSources'),
    ...[5, 10, 20].map((n, i) => ({ label: t('editor.snapDistance', { n }), checked: ed?.snapDistance === n, separator: i === 0, onSelect: () => void run('editor.set', { snapDistance: n }) })),
    flag('safeAreas', true),
    flag('spacing'),
    ...(['window', 'canvas', 'output'] as const).map((mode, i) => ({
      label: t(`preview.scale.${mode}`),
      checked: scale === mode,
      disabled: !!state.scenes?.studio?.enabled,
      separator: i === 0,
      onSelect: () => {
        applyScale(mode);
        void bridge.request('workspace.save', { previewScale: mode }).catch(() => undefined);
      },
    })),
  ];

  const scenes = state.scenes;
  const items: MenuItem[] = [
    ...transformItems,
    ...(scenes?.scenes ?? []).map((s, i) => ({
      label: s.name,
      // read back from the engine; studio mode: the list picks the Preview scene
      checked: s.id === (scenes?.editPortraitSceneId || (scenes?.studio?.enabled ? scenes.studio.previewSceneId : scenes?.currentSceneId)),
      disabled: !state.engineReady,
      separator: i === 0 && transformItems.length > 0,
      onSelect: () => void run('scene.select', { sceneId: s.id }),
    })),
    {
      label: previewEnabled ? t('preview.disable') : t('preview.enable'),
      separator: true,
      onSelect: () => setPreviewEnabled(!previewEnabled),
    },
    ...([1, 2, 4] as const).map((zoom, i) => ({
      label: zoom === 1 ? t('preview.zoomFit') : t('preview.zoomTo', { n: zoom * 100 }),
      disabled: !state.engineReady || !!state.scenes?.studio?.enabled,
      separator: i === 0,
      onSelect: () => void run('preview.zoom', zoom === 1 ? { zoom, panX: 0, panY: 0 } : { zoom }),
    })),
    {
      label: t(detached ? 'preview.attach' : 'preview.detach'),
      disabled: !state.engineReady,
      onSelect: () => void run('preview.detach', { detached: !detached }),
    },
  ];

  // In its own window the preview's menu is a Windows menu: the same entries, described to the host.
  useEffect(() => {
    const entries = items.filter((it) => it.label !== t('preview.enable') && it.label !== t('preview.disable'));
    const opensDialog = [t('transform.edit'), t('sources.properties')];
    showNativeMenu.current = () =>
      void bridge
        .request('preview.showMenu', {
          items: entries.map((it, i) => ({ id: String(i), label: it.label, checked: !!it.checked, disabled: !!it.disabled, separator: !!it.separator, front: opensDialog.includes(it.label) })),
        })
        .catch(() => undefined);
    chosen.current = (id) => entries[Number(id)]?.onSelect();
  });
  useEffect(() => bridge.on('preview.menu', (p) => chosen.current(p.id)), [bridge]);

  const v = state.video;
  const fps = state.stats?.activeFps;
  const ready = state.engineReady && !!ed;
  const editorTools = (
    <span className="editor-tools">
      <Tooltip text={t('editor.modeHint')}>
        <span className="editor-tools" role="group" aria-label={t('editor.mode')}>
          {(['edit', 'interact'] as const).map((m) => (
            <Button key={m} small aria-pressed={ed?.mode === m} disabled={!ready} onClick={() => void run('editor.set', { mode: m })}>
              {t(`editor.mode.${m}`)}
            </Button>
          ))}
        </span>
      </Tooltip>
      <Button small aria-pressed={!!ed?.snap} title={t('editor.snapHint')} disabled={!ready} onClick={() => void run('editor.set', { snap: !ed?.snap })}>
        {t('editor.snap')}
      </Button>
      <Menu label={t('editor.guides')} title={t('editor.guidesHint')} items={guideItems} open={guidesOpen} onOpenChange={setGuidesOpen} />
      <IconButton
        icon="undo"
        small
        label={ed?.canUndo ? t('editor.undoWhat', { d: opLabel(ed.undoLabel) }) : t('editor.undo')}
        disabled={!ready || !ed?.canUndo}
        onClick={() => void run('editor.undo')}
      />
      <IconButton
        icon="redo"
        small
        label={ed?.canRedo ? t('editor.redoWhat', { d: opLabel(ed.redoLabel) }) : t('editor.redo')}
        disabled={!ready || !ed?.canRedo}
        onClick={() => void run('editor.redo')}
      />
      <Button small data-testid="preview-detach" aria-pressed={detached} disabled={!state.engineReady} onClick={() => void run('preview.detach', { detached: !detached })}>
        {t(detached ? 'preview.attach' : 'preview.detach')}
      </Button>
      <Tooltip text={t('editor.help')}>
        <span className="small editor-tools__selection" data-testid="editor-selection">
          {selected ? (
            <>
              {t('editor.selected', { name: selected.name })}
              {selected.locked && (
                <>
                  {' '}
                  <Icon name="lock" size={12} label={t('sources.locked')} />
                </>
              )}
            </>
          ) : (
            t('editor.none')
          )}
        </span>
      </Tooltip>
    </span>
  );
  return (
    <Panel
      title={t('preview.title')}
      headerExtra={
        <span className="preview-head">
          <StudioControls />
        </span>
      }
      className="area-preview"
      bodyClassName="preview__body"
      actions={
        <span className="preview-actions">
          {editorTools}
          <Tooltip text={t('preview.infoHint')}>
            <span className="small muted mono">
              {v ? `${t('preview.resolution')} ${v.baseWidth}×${v.baseHeight}` : ''}
              {fps !== undefined ? ` · ${t('preview.fps')} ${fps.toFixed(1)}` : ''}
            </span>
          </Tooltip>
        </span>
      }
    >
      <StudioStatus />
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
        {detached && (
          <div className="preview__placeholder small muted">
            <div className="preview__off">
              <span>{t('preview.detached')}</span>
              <Button small onClick={() => void run('preview.detach', { detached: false })}>
                {t('preview.attach')}
              </Button>
            </div>
          </div>
        )}
        {!detached && !visible && (
          <div className="preview__placeholder small muted">
            {!state.engineReady ? (
              t('engine.starting')
            ) : panelDragging ? (
              t('dock.previewDragging')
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
