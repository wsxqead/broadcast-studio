import { Fragment, useCallback, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useApp } from '../app/context';
import {
  DETACHABLE,
  dropZone,
  minSize,
  movePanel,
  movePanelToRoot,
  activateTab,
  reorderTab,
  setSizes,
  SPLITTER_PX,
  type Node,
  type PanelId,
  type TabsNode,
  type Zone,
} from '../app/dockLayout';
import { setPanelDragging, useDock } from '../app/dockState';
import { useT, type MessageKey } from '../i18n';
import { AudioMixer } from './AudioMixer';
import { ChannelRail } from './ChannelRail';
import { ControlPanel } from './ControlPanel';
import { DockColumn } from './DockColumn';
import { PreviewArea } from './PreviewArea';
import { ScenePanel } from './ScenePanel';
import { SourcePanel } from './SourcePanel';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import { IconButton } from './ui/IconButton';
import { Menu, type MenuItem } from './ui/Menu';
import { Panel, PanelFrameContext } from './ui/Panel';
import { Splitter, type DragStart } from './ui/Splitter';

export const panelTitleKey = (p: PanelId) => `dock.panel.${p}` as MessageKey;

/** Content of one panel. Panels are the same components in the main window and in a panel window. */
export function PanelBody({ id }: { id: PanelId }) {
  switch (id) {
    case 'preview':
      return <PreviewArea />;
    case 'channels':
      return <ChannelRail />;
    case 'scenes':
      return <ScenePanel />;
    case 'sources':
      return <SourcePanel />;
    case 'mixer':
      return <AudioMixer />;
    case 'controls':
      return <ControlPanel />;
    case 'docks':
      return <DocksPanel />;
  }
}

function DocksPanel() {
  const { openDocks, state } = useApp();
  const t = useT();
  const any = (state.docks?.docks ?? []).some((d) => d.visible && !d.floating);
  return (
    <Panel
      title={t('dock.panel.docks')}
      className="area-docks"
      bodyClassName="docks__body"
      actions={
        <Button small onClick={() => openDocks()} data-testid="docks-manage">
          {t('menu.docks')}
        </Button>
      }
    >
      {any ? <DockColumn onManage={openDocks} /> : <div className="small muted dock-empty">{t('dock.docksEmpty')}</div>}
    </Panel>
  );
}

// ------------------------------------------------------------------ drag and drop

interface DropTarget {
  /** Panel of the group that is dropped on (its active panel), or null for the workspace edge. */
  panel: PanelId | null;
  zone: Zone;
  /** Reorder inside the same group: insert before this tab (null = at the end). */
  before?: PanelId | null;
  sameGroup?: boolean;
  rect: { x: number; y: number; width: number; height: number };
}
const EDGE_PX = 26;

function hitTest(root: HTMLElement, x: number, y: number, dragged: PanelId): DropTarget | null {
  const rr = root.getBoundingClientRect();
  if (x < rr.left || x > rr.right || y < rr.top || y > rr.bottom) return null;
  const R = { x: rr.left, y: rr.top, width: rr.width, height: rr.height };
  const edges: [Zone, boolean, DropTarget['rect']][] = [
    ['left', x - rr.left < EDGE_PX, { ...R, width: R.width * 0.25 }],
    ['right', rr.right - x < EDGE_PX, { ...R, x: R.x + R.width * 0.75, width: R.width * 0.25 }],
    ['top', y - rr.top < EDGE_PX, { ...R, height: R.height * 0.25 }],
    ['bottom', rr.bottom - y < EDGE_PX, { ...R, y: R.y + R.height * 0.75, height: R.height * 0.25 }],
  ];
  for (const [zone, hit, rect] of edges) if (hit) return { panel: null, zone, rect };
  for (const g of root.querySelectorAll<HTMLElement>('.dock-group')) {
    const r = g.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    const panels = (g.dataset.panels ?? '').split(',') as PanelId[];
    const target = g.dataset.active as PanelId;
    const rect = { x: r.left, y: r.top, width: r.width, height: r.height };
    const same = panels.includes(dragged);
    const zone = dropZone(rect, x, y);
    if (same && panels.length === 1) return null; // a lone panel dropped on itself
    if (same && zone === 'tab') {
      // reorder: the first tab whose middle is right of the pointer
      let before: PanelId | null = null;
      for (const tab of g.querySelectorAll<HTMLElement>('.dock-tab')) {
        const tr = tab.getBoundingClientRect();
        if (x < tr.left + tr.width / 2) {
          before = tab.dataset.panel as PanelId;
          break;
        }
      }
      return { panel: target, zone: 'tab', before, sameGroup: true, rect };
    }
    const half: DropTarget['rect'] =
      zone === 'left' ? { ...rect, width: rect.width / 2 } : zone === 'right' ? { ...rect, x: rect.x + rect.width / 2, width: rect.width / 2 } : zone === 'top' ? { ...rect, height: rect.height / 2 } : zone === 'bottom' ? { ...rect, y: rect.y + rect.height / 2, height: rect.height / 2 } : rect;
    return { panel: target === dragged ? (panels.find((p) => p !== dragged) ?? target) : target, zone, rect: half };
  }
  return null;
}

// ------------------------------------------------------------------ group (tab strip + panel)

function Group({ node, onDragTab }: { node: TabsNode; onDragTab: (p: PanelId, e: React.PointerEvent<HTMLElement>) => void }) {
  const { layout, update, detach, toggle } = useDock();
  const t = useT();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const locked = layout.locked;
  const active = node.active;
  const items: MenuItem[] = [
    { label: t('dock.detach'), disabled: locked || !DETACHABLE.includes(active), onSelect: () => detach(active) },
    { label: t('dock.hide'), disabled: locked, onSelect: () => toggle(active) },
    { label: locked ? t('dock.unlock') : t('dock.lock'), separator: true, onSelect: () => update((l) => ({ ...l, locked: !l.locked })) },
  ];
  return (
    <section className="dock-group" data-testid={`group-${active}`} data-panels={node.panels.join(',')} data-active={active} data-locked={locked ? '1' : undefined}>
      <header className="dock-group__head">
        <div className="dock-tabs" role="tablist" aria-label={t('dock.tabs')}>
          {node.panels.map((p) => (
            <button
              key={p}
              type="button"
              role="tab"
              aria-selected={p === active}
              className={`dock-tab${p === active ? ' is-active' : ''}`}
              data-panel={p}
              data-testid={`tab-${p}`}
              title={locked ? t(panelTitleKey(p)) : `${t(panelTitleKey(p))} — ${t('dock.dragHint')}`}
              onPointerDown={(e) => onDragTab(p, e)}
            >
              <Icon name="drag" size={12} className="dock-tab__grip" />
              <span className="dock-tab__label">{t(panelTitleKey(p))}</span>
            </button>
          ))}
        </div>
        <span className="dock-group__slot" ref={setSlot} />
        <Menu label={<Icon name="more" size={14} label={t('dock.panelMenu')} />} title={t('dock.panelMenu')} align="end" open={menuOpen} onOpenChange={setMenuOpen} items={items} />
      </header>
      <div className="dock-group__body">
        <PanelFrameContext.Provider value={{ slot }}>
          <PanelBody key={active} id={active} />
        </PanelFrameContext.Provider>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ tree

function NodeView({
  node,
  path,
  onDragTab,
}: {
  node: Node;
  path: number[];
  onDragTab: (p: PanelId, e: React.PointerEvent<HTMLElement>) => void;
}) {
  const { layout, update } = useDock();
  const t = useT();
  if (node.t === 'tabs') return <Group node={node} onDragTab={onDragTab} />;
  const row = node.dir === 'row';
  const axis = row ? 'width' : 'height';
  const resize =
    (i: number): DragStart =>
    (handle) => {
      const a = handle.previousElementSibling as HTMLElement | null;
      const b = handle.nextElementSibling as HTMLElement | null;
      const pa = a?.getBoundingClientRect()[axis] ?? 0;
      const pb = b?.getBoundingClientRect()[axis] ?? 0;
      const total = Math.max(1, pa + pb);
      const share = node.sizes[i] + node.sizes[i + 1];
      const ma = minSize(node.children[i])[row ? 'w' : 'h'];
      const mb = minSize(node.children[i + 1])[row ? 'w' : 'h'];
      return (d) => {
        const na = Math.min(Math.max(pa + d, ma), Math.max(ma, total - mb));
        const fa = (share * na) / total;
        update((l) => {
          const sizes = node.sizes.slice();
          sizes[i] = fa;
          sizes[i + 1] = share - fa;
          return setSizes(l, path, sizes);
        });
      };
    };
  return (
    <div className={`dock-split dock-split--${node.dir}`} data-testid={`split-${node.dir}`}>
      {node.children.map((c, i) => {
        const m = minSize(c);
        const style: CSSProperties = { flex: `${node.sizes[i]} ${node.sizes[i]} 0px`, [row ? 'minWidth' : 'minHeight']: row ? m.w : m.h };
        return (
          <Fragment key={`${panelKey(c)}`}>
            {i > 0 &&
              (layout.locked ? (
                <span className="dock-gap" style={{ [row ? 'width' : 'height']: SPLITTER_PX }} aria-hidden="true" />
              ) : (
                <Splitter
                  orientation={row ? 'vertical' : 'horizontal'}
                  label={t('dock.resize')}
                  className="dock-splitter"
                  onDragStart={resize(i - 1)}
                  onReset={() => update((l) => setSizes(l, path, node.sizes.map(() => 1)))}
                />
              ))}
            <div className="dock-cell" style={style}>
              <NodeView node={c} path={[...path, i]} onDragTab={onDragTab} />
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}

function panelKey(n: Node): string {
  return n.t === 'tabs' ? n.panels[0] : `s:${n.children.map(panelKey).join('+')}`;
}

/**
 * The docking workspace: the layout tree of split areas and tab groups.
 * Dragging a tab moves the panel (drop on a group's centre = tab, on a side =
 * split, on the workspace edge = a new outer column/row). While a drag runs the
 * native preview is hidden (usePanelDragging), so the drop marker is drawn over
 * ordinary HTML and no overlay window or transparent video overlay is needed.
 */
export function DockWorkspace() {
  const { layout, update } = useDock();
  const t = useT();
  const rootRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ panel: PanelId; x: number; y: number; target: DropTarget | null } | null>(null);

  const onDragTab = useCallback(
    (panel: PanelId, e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      const el = e.currentTarget;
      const sx = e.clientX;
      const sy = e.clientY;
      let started = false;
      const locked = layout.locked;
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // synthetic pointer events (UI tests) have no real pointer to capture
      }
      const hit = (x: number, y: number) => (rootRef.current ? hitTest(rootRef.current, x, y, panel) : null);
      const finish = (apply: boolean, x: number, y: number) => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', cancel);
        window.removeEventListener('keydown', key, true);
        if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
        const target = started ? hit(x, y) : null;
        setDrag(null);
        setPanelDragging(false);
        if (!started) {
          if (apply) update((l) => activateTab(l, panel)); // a click
          return;
        }
        if (!apply || !target) return;
        update((l) => {
          if (target.panel === null) return movePanelToRoot(l, panel, target.zone as Exclude<Zone, 'tab'>);
          if (target.sameGroup) return reorderTab(l, panel, target.before ?? null);
          return movePanel(l, panel, target.panel, target.zone);
        });
      };
      const move = (ev: PointerEvent) => {
        if (locked) return;
        if (!started && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
        if (!started) {
          started = true;
          setPanelDragging(true);
        }
        setDrag({ panel, x: ev.clientX, y: ev.clientY, target: hit(ev.clientX, ev.clientY) });
      };
      const up = (ev: PointerEvent) => finish(true, ev.clientX, ev.clientY);
      const cancel = (ev: PointerEvent) => finish(false, ev.clientX, ev.clientY);
      const key = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.stopPropagation();
          finish(false, 0, 0);
        }
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', cancel);
      window.addEventListener('keydown', key, true);
    },
    [layout.locked, update],
  );

  const body: ReactNode = layout.root ? (
    <NodeView node={layout.root} path={[]} onDragTab={onDragTab} />
  ) : (
    <div className="dock-empty-workspace small muted" data-testid="dock-empty">
      {t('dock.emptyWorkspace')}
    </div>
  );
  return (
    <main className="dock-root" ref={rootRef} data-testid="dock-root" data-locked={layout.locked ? '1' : undefined} data-dragging={drag ? '1' : undefined}>
      {body}
      {drag?.target && (
        <div
          className={`dock-drop dock-drop--${drag.target.zone}`}
          data-testid="dock-drop"
          data-zone={drag.target.zone}
          data-edge={drag.target.panel === null ? '1' : undefined}
          style={{ left: drag.target.rect.x, top: drag.target.rect.y, width: drag.target.rect.width, height: drag.target.rect.height }}
        />
      )}
      {drag && (
        <div className="dock-ghost" style={{ left: drag.x + 12, top: drag.y + 12 }} data-testid="dock-ghost">
          {t(panelTitleKey(drag.panel))}
        </div>
      )}
    </main>
  );
}

/** A detached panel's own window: one panel, no tab strip, a button that docks it back. */
export function WindowPanel({ panel }: { panel: PanelId }) {
  const { redock } = useDock();
  const t = useT();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <section className="dock-group dock-group--window" data-testid={`window-${panel}`}>
      <header className="dock-group__head">
        <span className="dock-tab is-active dock-tab--static">
          <span className="dock-tab__label">{t(panelTitleKey(panel))}</span>
        </span>
        <span className="dock-group__slot" ref={setSlot} />
        <IconButton icon="panel" small label={t('dock.redock')} onClick={() => redock(panel)} data-testid="window-redock" />
      </header>
      <div className="dock-group__body">
        <PanelFrameContext.Provider value={{ slot }}>
          <PanelBody id={panel} />
        </PanelFrameContext.Provider>
      </div>
    </section>
  );
}
