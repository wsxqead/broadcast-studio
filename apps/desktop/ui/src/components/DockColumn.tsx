import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { clipRects, useOcclusions } from '../app/occlusion';
import { dockSlots, subscribeDockSlots, useDockSlot, useDockSlotsVersion } from '../app/dockSlots';
import { dockErrorFix } from '../app/dockUrl';
import { useT, type MessageKey } from '../i18n';
import type { DockInfo, DockSide } from '../protocol/types';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Menu, type MenuItem } from './ui/Menu';
import { Splitter, type DragStart } from './ui/Splitter';

/** Docks shown in a column: visible, not floating, on that side (host order). */
export function columnDocks(docks: readonly DockInfo[], side?: DockSide): DockInfo[] {
  return docks.filter((d) => d.visible && !d.floating && (side === undefined || d.side === side));
}

function statusTone(d: DockInfo): 'warn' | 'danger' | undefined {
  if (d.status === 'failed' || d.status === 'crashed') return 'danger';
  if (d.status === 'loading' || d.status === 'creating') return 'warn';
  return undefined;
}

/** One docked dock: a header (navigation, menu) and the area the native page window covers. */
function DockFrame({ dock, grow, onManage }: { dock: DockInfo; grow: number; onManage: (id: string) => void }) {
  const { run } = useApp();
  const t = useT();
  const slot = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  useDockSlot(dock.id, slot);
  const nav = (action: string) => void run('dock.navigate', { id: dock.id, action });
  const update = (params: Record<string, unknown>) => void run('dock.update', { id: dock.id, ...params });
  const tone = statusTone(dock);
  const broken = dock.status === 'failed' || dock.status === 'crashed';
  const items: MenuItem[] = [
    { label: t('docks.reload'), onSelect: () => nav('reload') },
    { label: t('docks.home'), onSelect: () => nav('home') },
    { label: dock.muted ? t('docks.unmute') : t('docks.mute'), separator: true, onSelect: () => update({ muted: !dock.muted }) },
    { label: t('docks.float'), separator: true, onSelect: () => update({ floating: true }) },
    { label: t('docks.hide'), onSelect: () => update({ visible: false }) },
    { label: t('docks.settings'), separator: true, onSelect: () => onManage(dock.id) },
  ];
  return (
    <section className="dock" style={{ flexGrow: grow }} data-testid={`dock-${dock.id}`}>
      <header className="dock__header">
        <Button small aria-label={t('docks.back')} title={t('docks.back')} disabled={!dock.canGoBack} onClick={() => nav('back')}>
          ←
        </Button>
        <Button small aria-label={t('docks.forward')} title={t('docks.forward')} disabled={!dock.canGoForward} onClick={() => nav('forward')}>
          →
        </Button>
        <Button small aria-label={t('docks.reload')} title={t('docks.reload')} onClick={() => nav(dock.status === 'loading' ? 'stop' : 'reload')}>
          {dock.status === 'loading' ? '✕' : '⟳'}
        </Button>
        <span className="dock__name grow" title={dock.title || dock.name}>
          {dock.name}
        </span>
        {tone && <Badge tone={tone}>{t(`docks.status.${dock.status}` as MessageKey)}</Badge>}
        {!dock.muted && <Badge tone="warn">{t('docks.audioOn')}</Badge>}
        <Menu label="⋮" open={menuOpen} onOpenChange={setMenuOpen} items={items} />
      </header>
      {broken && (
        <div className="dock__error small" role="status">
          {t(`docks.error.${dock.error.startsWith('http_') ? 'http' : dock.error || 'error'}` as MessageKey, { d: dock.httpStatus })}{' '}
          <span className="muted">{t(`p16.fix.${dockErrorFix(dock.error)}` as MessageKey)}</span>{' '}
          <Button small onClick={() => nav('reload')}>
            {t('docks.retry')}
          </Button>{' '}
          <Button small onClick={() => onManage(dock.id)}>
            {t('p16.edit')}
          </Button>
        </div>
      )}
      {/* The native page window is placed over this element. */}
      <div className="dock__page" ref={slot} />
    </section>
  );
}

/**
 * A column of docked browser docks (left or right of the workspace). Its
 * width is a workspace layout value; the height share of each dock is the
 * dock's `size` (saved by the host).
 */
export function DockColumn({ side, onManage }: { side?: DockSide; onManage: (id: string) => void }) {
  const { state, run } = useApp();
  const t = useT();
  const docks = columnDocks(state.docks?.docks ?? [], side);
  // Phase 15: in a wide, short panel (e.g. the bottom row) the docks sit side by side, in a tall one they stack.
  const asideRef = useRef<HTMLElement>(null);
  const [horizontal, setHorizontal] = useState(false);
  const hasDocks = docks.length > 0;
  useLayoutEffect(() => {
    const el = asideRef.current;
    if (!el) return undefined;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setHorizontal(r.width >= r.height * 1.5);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasDocks]);
  const dim = horizontal ? 'width' : 'height';
  // Height shares while dragging (committed to the host when the drag pauses).
  const [local, setLocal] = useState<Record<string, number>>({});
  const commit = useRef<number | undefined>(undefined);
  if (docks.length === 0) return null;
  const sizeOf = (d: DockInfo) => local[d.id] ?? d.size;

  const between = (a: DockInfo, b: DockInfo): DragStart => (handle) => {
    const col = handle.closest('.dock-column');
    const ha = col?.querySelector<HTMLElement>(`[data-testid="dock-${a.id}"]`)?.getBoundingClientRect()[dim] ?? 0;
    const hb = col?.querySelector<HTMLElement>(`[data-testid="dock-${b.id}"]`)?.getBoundingClientRect()[dim] ?? 0;
    const sa = sizeOf(a);
    const sb = sizeOf(b);
    const total = Math.max(1, ha + hb);
    return (delta) => {
      const share = Math.min(0.9, Math.max(0.1, (ha + delta) / total));
      const next = { [a.id]: Math.max(0.1, (sa + sb) * share), [b.id]: Math.max(0.1, (sa + sb) * (1 - share)) };
      setLocal((cur) => ({ ...cur, ...next }));
      window.clearTimeout(commit.current);
      commit.current = window.setTimeout(() => {
        void Promise.all(Object.entries(next).map(([id, size]) => run('dock.update', { id, size: Math.round(size * 1000) / 1000 }))).then(() =>
          setLocal({}),
        );
      }, 300);
    };
  };

  return (
    <aside ref={asideRef} className={`dock-column dock-column--${side ?? 'all'}${horizontal ? ' dock-column--row' : ''}`} aria-label={t('docks.column')}>
      {docks.map((d, i) => (
        <Fragment key={d.id}>
          {i > 0 && (
            <Splitter
              orientation={horizontal ? 'vertical' : 'horizontal'}
              label={t('docks.resize')}
              onDragStart={between(docks[i - 1], d)}
              onReset={() => {
                void run('dock.update', { id: docks[i - 1].id, size: 1 });
                void run('dock.update', { id: d.id, size: 1 });
              }}
            />
          )}
          <DockFrame dock={d} grow={sizeOf(d)} onManage={onManage} />
        </Fragment>
      ))}
    </aside>
  );
}

/**
 * Sends the rectangles of the docked docks to the host (dock.setBounds), with
 * the floating UI rectangles over them. Nothing is shown while a modal
 * dialog covers the window (like the preview).
 */
export function DockBoundsSync() {
  const { bridge, state, overlayOpen } = useApp();
  const occlusions = useOcclusions();
  const slotsVersion = useDockSlotsVersion();
  const hidden = overlayOpen || !!state.shutdown;
  const docksKey = JSON.stringify((state.docks?.docks ?? []).map((d) => [d.id, d.visible, d.floating, d.side, d.size]));

  useEffect(() => {
    if (!bridge.connected) return undefined;
    let frame = 0;
    let last = '';
    const send = () => {
      frame = 0;
      const docks: { id: string; x: number; y: number; width: number; height: number }[] = [];
      if (!hidden)
        for (const [id, el] of dockSlots()) {
          const r = el.getBoundingClientRect();
          if (r.width >= 1 && r.height >= 1) docks.push({ id, x: r.left, y: r.top, width: r.width, height: r.height });
        }
      const occ = docks.flatMap((d) => clipRects(occlusions, d));
      const params = { docks, occlusions: occ.slice(0, 16) };
      const key = JSON.stringify(params);
      if (key === last) return;
      last = key;
      bridge.request('dock.setBounds', params).catch(() => {
        last = '';
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(send);
    };
    const ro = new ResizeObserver(schedule);
    for (const el of dockSlots().values()) ro.observe(el);
    const off = subscribeDockSlots(schedule);
    window.addEventListener('resize', schedule);
    send();
    return () => {
      ro.disconnect();
      off();
      window.removeEventListener('resize', schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [bridge, hidden, occlusions, slotsVersion, docksKey]);
  return null;
}
