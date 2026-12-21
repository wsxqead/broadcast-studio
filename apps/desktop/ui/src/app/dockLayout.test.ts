import { describe, expect, it } from 'vitest';
import {
  PANEL_IDS,
  activateTab,
  defaultLayout,
  detachPanel,
  dropZone,
  hidePanel,
  layoutFromLegacy,
  minSize,
  movePanel,
  movePanelToRoot,
  panelsOf,
  parseDockLayout,
  placeBack,
  reorderTab,
  sanitizeDockLayout,
  serializeDockLayout,
  setLocked,
  setSizes,
  showPanel,
  togglePanel,
  updateFloat,
  type DockLayout,
  type Node,
} from './dockLayout';

const visible = (l: DockLayout) => panelsOf(l.root).sort();
/** Every panel exactly once across tree, hidden and floats. */
function accounted(l: DockLayout): string[] {
  return [...panelsOf(l.root), ...l.hidden, ...l.floats.map((f) => f.panel)].sort();
}
const ALL = [...PANEL_IDS].sort();
function sumOk(n: Node | null): boolean {
  if (!n || n.t === 'tabs') return true;
  const s = n.sizes.reduce((a, b) => a + b, 0);
  return Math.abs(s - 1) < 1e-9 && n.sizes.length === n.children.length && n.children.length >= 2 && n.children.every(sumOk);
}

describe('defaultLayout', () => {
  it('keeps the Phase 14 arrangement and accounts for every panel once', () => {
    const l = defaultLayout();
    expect(accounted(l)).toEqual(ALL);
    expect(visible(l)).toEqual(['channels', 'controls', 'mixer', 'preview', 'scenes', 'sources']);
    expect(l.hidden).toEqual(['docks']);
    expect(sumOk(l.root)).toBe(true);
  });
});

describe('movePanel', () => {
  it('docks beside another group and keeps every panel exactly once', () => {
    const l = movePanel(defaultLayout(), 'scenes', 'preview', 'right');
    expect(accounted(l)).toEqual(ALL);
    expect(sumOk(l.root)).toBe(true);
    // scenes is now in a row with preview
    const col = (l.root as unknown as { children: Node[] }).children[1] as unknown as { children: Node[]; dir: string };
    const top = col.children[0] as unknown as { t: string; dir: string; children: Node[] };
    expect(top.t).toBe('split');
    expect(top.dir).toBe('row');
    expect(panelsOf(top as unknown as Node)).toEqual(['preview', 'scenes']);
  });

  it('combines panels as tabs and activates the dropped one', () => {
    const l = movePanel(defaultLayout(), 'sources', 'scenes', 'tab');
    const group = (function find(n: Node): Node | null {
      if (n.t === 'tabs') return n.panels.includes('scenes') ? n : null;
      for (const c of n.children) {
        const r = find(c);
        if (r) return r;
      }
      return null;
    })(l.root!);
    expect(group).toMatchObject({ t: 'tabs', panels: ['scenes', 'sources'], active: 'sources' });
    expect(accounted(l)).toEqual(ALL);
  });

  it('collapses emptied groups and same-direction splits', () => {
    // moving scenes onto the left of sources keeps one row of panels (no nested row in a row)
    const l = movePanel(defaultLayout(), 'mixer', 'scenes', 'left');
    const bottom = ((l.root as unknown as { children: Node[] }).children[1] as unknown as { children: Node[] }).children[1] as unknown as { dir: string; children: Node[] };
    expect(bottom.dir).toBe('row');
    expect(bottom.children.every((c) => c.t === 'tabs')).toBe(true);
    expect(panelsOf(bottom as unknown as Node)).toEqual(['mixer', 'scenes', 'sources', 'controls']);
    expect(sumOk(l.root)).toBe(true);
  });

  it('ignores dropping a panel on itself or on a hidden target', () => {
    const l = defaultLayout();
    expect(movePanel(l, 'scenes', 'scenes', 'left')).toBe(l);
    expect(movePanel(l, 'scenes', 'docks', 'left')).toBe(l);
  });

  it('moves to the outer edge of the workspace', () => {
    const l = movePanelToRoot(defaultLayout(), 'controls', 'right');
    expect(accounted(l)).toEqual(ALL);
    expect(l.root!.t).toBe('split');
    expect(panelsOf(l.root).at(-1)).toBe('controls');
  });

  it('remembers where a panel came from', () => {
    const l = movePanel(defaultLayout(), 'scenes', 'preview', 'tab');
    expect(l.homes.scenes).toMatchObject({ near: 'sources', zone: 'left' });
  });
});

describe('hide, show, detach', () => {
  it('hides and brings a panel back next to its old neighbour', () => {
    const hidden = hidePanel(defaultLayout(), 'sources');
    expect(visible(hidden)).not.toContain('sources');
    expect(hidden.hidden).toContain('sources');
    const back = showPanel(hidden, 'sources');
    expect(back.hidden).not.toContain('sources');
    expect(accounted(back)).toEqual(ALL);
    // placed again between scenes and mixer
    expect(panelsOf(back.root)).toEqual(['channels', 'preview', 'scenes', 'sources', 'mixer', 'controls']);
  });

  it('panels hidden together come back in their old order whichever is shown first', () => {
    for (const order of [['mixer', 'sources'], ['sources', 'mixer']] as const) {
      let l = hidePanel(hidePanel(defaultLayout(), 'mixer'), 'sources');
      for (const p of order) l = showPanel(l, p);
      expect(panelsOf(l.root)).toEqual(['channels', 'preview', 'scenes', 'sources', 'mixer', 'controls']);
    }
    // hidden sources then mixer: every order of coming back is exact
    for (const order of [['mixer', 'sources'], ['sources', 'mixer']] as const) {
      let l = hidePanel(hidePanel(defaultLayout(), 'sources'), 'mixer');
      for (const p of order) l = showPanel(l, p);
      expect(panelsOf(l.root)).toEqual(['channels', 'preview', 'scenes', 'sources', 'mixer', 'controls']);
    }
  });

  it('shows the browser docks as a tab of the mixer by default', () => {
    const l = showPanel(defaultLayout(), 'docks');
    expect(accounted(l)).toEqual(ALL);
    expect(l.hidden).toEqual([]);
    expect(togglePanel(l, 'docks').hidden).toEqual(['docks']);
  });

  it('works when everything else is hidden', () => {
    let l = defaultLayout();
    for (const p of PANEL_IDS) l = hidePanel(l, p);
    expect(l.root).toBeNull();
    l = showPanel(l, 'preview');
    expect(visible(l)).toEqual(['preview']);
    l = showPanel(l, 'scenes');
    expect(accounted(l)).toEqual(ALL);
  });

  it('detaches only detachable panels and re-docks them', () => {
    const rect = { x: 100, y: 80, width: 360, height: 420 };
    const l = detachPanel(defaultLayout(), 'mixer', rect);
    expect(l.floats).toEqual([{ panel: 'mixer', ...rect }]);
    expect(visible(l)).not.toContain('mixer');
    expect(accounted(l)).toEqual(ALL);
    expect(detachPanel(defaultLayout(), 'preview', rect)).toEqual(defaultLayout());
    const moved = updateFloat(l, 'mixer', { x: -1900, y: 20, width: 400, height: 300 });
    expect(moved.floats[0]).toMatchObject({ x: -1900, width: 400 });
    const back = placeBack(moved, 'mixer');
    expect(back.floats).toEqual([]);
    expect(panelsOf(back.root)).toContain('mixer');
    expect(accounted(back)).toEqual(ALL);
  });

  it('hiding a detached panel closes its window entry', () => {
    const l = detachPanel(defaultLayout(), 'scenes', { x: 0, y: 0, width: 300, height: 300 });
    const h = togglePanel(l, 'scenes');
    expect(h.floats).toEqual([]);
    expect(h.hidden).toContain('scenes');
  });
});

describe('tabs, sizes, lock', () => {
  it('activates and reorders tabs', () => {
    let l = movePanel(defaultLayout(), 'sources', 'scenes', 'tab');
    l = movePanel(l, 'mixer', 'scenes', 'tab'); // scenes, sources, mixer
    l = reorderTab(l, 'mixer', 'scenes');
    const g = (function find(n: Node): Node | null {
      if (n.t === 'tabs') return n.panels.includes('mixer') ? n : null;
      for (const c of n.children) {
        const r = find(c);
        if (r) return r;
      }
      return null;
    })(l.root!);
    expect(g).toMatchObject({ panels: ['mixer', 'scenes', 'sources'], active: 'mixer' });
    const a = activateTab(l, 'scenes');
    expect((a.root as never as { children: unknown[] }).children).toBeDefined();
    expect(accounted(a)).toEqual(ALL);
  });

  it('sets split shares and normalises them', () => {
    const l = setSizes(defaultLayout(), [], [1, 3]);
    expect((l.root as { sizes: number[] }).sizes).toEqual([0.25, 0.75]);
    expect(setSizes(defaultLayout(), [], [1])).toEqual(defaultLayout()); // wrong length ignored
  });

  it('locks', () => {
    expect(setLocked(defaultLayout(), true).locked).toBe(true);
  });

  it('minimum size grows with the arrangement', () => {
    const m = minSize(defaultLayout().root!);
    expect(m.w).toBeGreaterThan(600);
    expect(m.h).toBeGreaterThan(300);
  });
});

describe('dropZone', () => {
  const r = { x: 100, y: 100, width: 400, height: 300 };
  it('maps the pointer to a zone', () => {
    expect(dropZone(r, 300, 110)).toBe('tab'); // tab strip
    expect(dropZone(r, 300, 250)).toBe('tab'); // centre
    expect(dropZone(r, 110, 250)).toBe('left');
    expect(dropZone(r, 490, 250)).toBe('right');
    expect(dropZone(r, 300, 160)).toBe('top');
    expect(dropZone(r, 300, 390)).toBe('bottom');
  });
});

describe('sanitize / persistence', () => {
  it('round-trips', () => {
    let l = movePanel(defaultLayout(), 'sources', 'scenes', 'tab');
    l = detachPanel(l, 'mixer', { x: 5, y: 6, width: 300, height: 400 });
    l = setLocked(l, true);
    expect(parseDockLayout(serializeDockLayout(l))).toEqual(l);
  });

  it('rejects damaged data instead of throwing', () => {
    for (const bad of ['', '{', 'null', '[]', '{"v":2}', '{"v":1,"root":null,"floats":[]}', '{"v":1,"root":{"t":"x"}}']) expect(parseDockLayout(bad)).toBeNull();
    expect(sanitizeDockLayout(undefined)).toBeNull();
  });

  it('drops unknown and duplicate panels and restores missing ones', () => {
    const l = sanitizeDockLayout({
      v: 1,
      root: { t: 'split', dir: 'row', sizes: [1, -2, 'x'], children: [{ t: 'tabs', panels: ['preview', 'bogus', 'preview'], active: 'nope' }, { t: 'tabs', panels: ['scenes'], active: 'scenes' }, { t: 'tabs', panels: [], active: 'x' }] },
      hidden: ['scenes', 'zzz'],
      floats: [{ panel: 'preview', x: 1, y: 1, width: 300, height: 300 }, { panel: 'mixer', x: 'a' }],
      locked: 'yes',
    })!;
    expect(l).not.toBeNull();
    expect(accounted(l)).toEqual(ALL); // every known panel exactly once
    expect(l.floats).toEqual([]); // preview cannot float; mixer entry malformed
    expect(l.locked).toBe(false);
    expect(sumOk(l.root)).toBe(true);
  });

  it('clamps float sizes and survives a deep or huge tree', () => {
    const l = sanitizeDockLayout({ v: 1, root: { t: 'tabs', panels: ['preview'], active: 'preview' }, hidden: [], floats: [{ panel: 'mixer', x: 99999, y: -99999, width: 1, height: 1e9 }] })!;
    expect(l.floats[0].width).toBe(200);
    expect(l.floats[0].height).toBe(8000);
    let deep: unknown = { t: 'tabs', panels: ['preview'], active: 'preview' };
    for (let i = 0; i < 50; i++) deep = { t: 'split', dir: i % 2 ? 'row' : 'col', sizes: [1, 1], children: [deep, { t: 'tabs', panels: ['scenes'], active: 'scenes' }] };
    expect(() => sanitizeDockLayout({ v: 1, root: deep, hidden: [], floats: [] })).not.toThrow();
  });

  it('migrates the Phase 14 hidden flags', () => {
    const l = layoutFromLegacy({ hideMixer: 1, hideScenes: 1 });
    expect(l.hidden).toEqual(expect.arrayContaining(['mixer', 'scenes', 'docks']));
    expect(visible(l)).toEqual(['channels', 'controls', 'preview', 'sources']);
  });
});
