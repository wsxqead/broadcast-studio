// Docking layout model (Phase 15, D-105). Pure data + pure functions: no React, no engine.
//
// A layout is a tree. A "split" lays its children out in a row or a column
// (sizes are shares that sum to 1); a "tabs" group holds one or more panels
// with one active tab. Panels that are hidden or detached into their own window
// are not in the tree. The whole value is saved as JSON in the workspace
// document (field dockLayout) and is always re-validated on load: a damaged
// value falls back to the default layout and never throws.
//
// Web analogy: this is a small version of what Golden Layout / VS Code's
// editor groups do; we keep our own because drag-and-drop and resizing must
// cooperate with the native preview window (airspace) and the occlusion rules.

export const PANEL_IDS = ['preview', 'channels', 'scenes', 'sources', 'mixer', 'controls', 'docks'] as const;
export type PanelId = (typeof PANEL_IDS)[number];

/** Panels that can live in their own window. The preview and the browser docks are native windows of the main window (docs/42 §5). */
export const DETACHABLE: readonly PanelId[] = ['channels', 'scenes', 'sources', 'mixer', 'controls'];

export type Dir = 'row' | 'col';
export type Zone = 'left' | 'right' | 'top' | 'bottom' | 'tab';

export interface TabsNode {
  t: 'tabs';
  panels: PanelId[];
  active: PanelId;
}
export interface SplitNode {
  t: 'split';
  dir: Dir;
  sizes: number[]; // shares, sum 1
  children: Node[];
}
export type Node = TabsNode | SplitNode;

export interface FloatWin {
  panel: PanelId;
  x: number; // physical screen pixels (host coordinates)
  y: number;
  width: number;
  height: number;
}

/**
 * Where a hidden or detached panel goes back to: next to `near` on `zone`.
 * `alt` lists further neighbours (nearest first): when `near` is hidden too, the first
 * neighbour that is shown decides, so panels hidden together come back in their old order.
 */
export interface HomeCandidate {
  near: PanelId;
  zone: Zone;
}
export interface HomeHint extends HomeCandidate {
  alt?: HomeCandidate[];
}

export interface DockLayout {
  v: 1;
  root: Node | null;
  hidden: PanelId[];
  floats: FloatWin[];
  locked: boolean;
  homes: Partial<Record<PanelId, HomeHint>>;
}

/** Minimum panel sizes in CSS px (behaviour limits, not design values). */
export const PANEL_MIN: Record<PanelId, { w: number; h: number }> = {
  preview: { w: 320, h: 180 },
  channels: { w: 56, h: 120 },
  scenes: { w: 140, h: 100 },
  sources: { w: 140, h: 100 },
  mixer: { w: 200, h: 100 },
  controls: { w: 200, h: 140 },
  docks: { w: 200, h: 140 },
};
export const GROUP_HEADER_PX = 28;
export const SPLITTER_PX = 8; // = --size-splitter

const ZONES = ['left', 'right', 'top', 'bottom', 'tab'];
const isPanel = (v: unknown): v is PanelId => typeof v === 'string' && (PANEL_IDS as readonly string[]).includes(v);

// ------------------------------------------------------------------ defaults

function tabs(p: PanelId): TabsNode {
  return { t: 'tabs', panels: [p], active: p };
}

/** The Phase 14 arrangement: channel rail | preview over a row of panels. Browser docks start hidden. */
export function defaultLayout(): DockLayout {
  return {
    v: 1,
    root: {
      t: 'split',
      dir: 'row',
      sizes: [0.05, 0.95],
      children: [
        tabs('channels'),
        {
          t: 'split',
          dir: 'col',
          sizes: [0.64, 0.36],
          children: [
            tabs('preview'),
            {
              t: 'split',
              dir: 'row',
              sizes: [0.2, 0.22, 0.34, 0.24],
              children: [tabs('scenes'), tabs('sources'), tabs('mixer'), tabs('controls')],
            },
          ],
        },
      ],
    },
    hidden: ['docks'],
    floats: [],
    locked: false,
    homes: { docks: { near: 'mixer', zone: 'tab' } },
  };
}

// ------------------------------------------------------------------ queries

export function panelsOf(node: Node | null): PanelId[] {
  if (!node) return [];
  return node.t === 'tabs' ? [...node.panels] : node.children.flatMap(panelsOf);
}

/** Panels the user can currently see in the main window. */
export function shownPanels(l: DockLayout): PanelId[] {
  return panelsOf(l.root);
}

export function isDetached(l: DockLayout, p: PanelId): boolean {
  return l.floats.some((f) => f.panel === p);
}

export function isHidden(l: DockLayout, p: PanelId): boolean {
  return l.hidden.includes(p);
}

/** Minimum size (CSS px) of a node, summed along the split direction. */
export function minSize(node: Node): { w: number; h: number } {
  if (node.t === 'tabs') {
    const m = node.panels.map((p) => PANEL_MIN[p]);
    return { w: Math.max(...m.map((x) => x.w)), h: Math.max(...m.map((x) => x.h)) + GROUP_HEADER_PX };
  }
  const kids = node.children.map(minSize);
  const gaps = (node.children.length - 1) * SPLITTER_PX;
  return node.dir === 'row'
    ? { w: kids.reduce((a, k) => a + k.w, 0) + gaps, h: Math.max(...kids.map((k) => k.h)) }
    : { w: Math.max(...kids.map((k) => k.w)), h: kids.reduce((a, k) => a + k.h, 0) + gaps };
}

// ------------------------------------------------------------------ normalisation

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function normalizeSizes(sizes: number[], n: number): number[] {
  const ok = sizes.length === n && sizes.every((s) => Number.isFinite(s) && s > 0);
  const raw = ok ? sizes : Array<number>(n).fill(1);
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((s) => s / sum);
}

/**
 * Removes empty groups, collapses splits with a single child and merges a split
 * into its parent when both lay out in the same direction. Returns null when empty.
 */
export function prune(node: Node | null): Node | null {
  if (!node) return null;
  if (node.t === 'tabs') {
    if (node.panels.length === 0) return null;
    return { ...node, active: node.panels.includes(node.active) ? node.active : node.panels[0] };
  }
  const kids: Node[] = [];
  const sizes: number[] = [];
  node.children.forEach((c, i) => {
    const p = prune(c);
    if (!p) return;
    if (p.t === 'split' && p.dir === node.dir) {
      // Same direction: splice the grandchildren in, keeping their share of this slot.
      p.children.forEach((g, gi) => {
        kids.push(g);
        sizes.push(node.sizes[i] * p.sizes[gi]);
      });
    } else {
      kids.push(p);
      sizes.push(node.sizes[i]);
    }
  });
  if (kids.length === 0) return null;
  if (kids.length === 1) return kids[0];
  return { t: 'split', dir: node.dir, children: kids, sizes: normalizeSizes(sizes, kids.length) };
}

/** Removes a panel from the tree (children list and sizes stay aligned). */
function removePanel(root: Node | null, p: PanelId): Node | null {
  const walk = (n: Node): Node | null => {
    if (n.t === 'tabs') {
      const panels = n.panels.filter((x) => x !== p);
      return panels.length === 0 ? null : { ...n, panels, active: panels.includes(n.active) ? n.active : panels[0] };
    }
    const kids: Node[] = [];
    const sizes: number[] = [];
    n.children.forEach((c, i) => {
      const w = walk(c);
      if (w) {
        kids.push(w);
        sizes.push(n.sizes[i]);
      }
    });
    if (kids.length === 0) return null;
    return { ...n, children: kids, sizes: normalizeSizes(sizes, kids.length) };
  };
  return prune(root ? walk(root) : null);
}
/** The group node that holds `p`, with its parent chain as child indexes. */
function locate(root: Node | null, p: PanelId): { path: number[]; node: TabsNode } | null {
  const walk = (n: Node, path: number[]): { path: number[]; node: TabsNode } | null => {
    if (n.t === 'tabs') return n.panels.includes(p) ? { path, node: n } : null;
    for (let i = 0; i < n.children.length; i++) {
      const r = walk(n.children[i], [...path, i]);
      if (r) return r;
    }
    return null;
  };
  return root ? walk(root, []) : null;
}

function replaceAt(root: Node, path: number[], next: Node): Node {
  if (path.length === 0) return next;
  if (root.t !== 'split') return root;
  const [i, ...rest] = path;
  return { ...root, children: root.children.map((c, ci) => (ci === i ? replaceAt(c, rest, next) : c)) };
}

function nodeAt(root: Node | null, path: number[]): Node | null {
  let n: Node | null = root;
  for (const i of path) {
    if (!n || n.t !== 'split') return null;
    n = n.children[i] ?? null;
  }
  return n;
}

// ------------------------------------------------------------------ operations

const ZONE_DIR: Record<Exclude<Zone, 'tab'>, { dir: Dir; before: boolean }> = {
  left: { dir: 'row', before: true },
  right: { dir: 'row', before: false },
  top: { dir: 'col', before: true },
  bottom: { dir: 'col', before: false },
};

/** Inserts `p` as a new group beside the group at `path` (zone), or into it as a tab. */
function insertAt(root: Node | null, path: number[], zone: Zone, p: PanelId): Node {
  const fresh = tabs(p);
  if (!root) return fresh;
  const target = nodeAt(root, path);
  if (!target) return insertAt(root, [], 'bottom', p);
  if (zone === 'tab') {
    if (target.t !== 'tabs') return insertAt(root, path, 'bottom', p);
    return replaceAt(root, path, { ...target, panels: [...target.panels, p], active: p });
  }
  const { dir, before } = ZONE_DIR[zone];
  const pair: Node[] = before ? [fresh, target] : [target, fresh];
  const split: SplitNode = { t: 'split', dir, sizes: before ? [0.35, 0.65] : [0.65, 0.35], children: pair };
  return replaceAt(root, path, split);
}

function finish(l: DockLayout, root: Node | null): DockLayout {
  return { ...l, root: prune(root) };
}

function homeOf(l: DockLayout, p: PanelId): HomeHint | undefined {
  const at = locate(l.root, p);
  if (!at) return l.homes[p];
  const n = at.node;
  if (n.panels.length > 1) {
    const near = n.panels.find((x) => x !== p);
    return near ? { near, zone: 'tab' } : undefined;
  }
  if (at.path.length === 0) return undefined;
  const parentPath = at.path.slice(0, -1);
  const parent = nodeAt(l.root, parentPath);
  if (!parent || parent.t !== 'split') return undefined;
  const idx = at.path[at.path.length - 1];
  // Neighbours by distance, the one before us first: "after the previous panel" keeps the order of a row.
  const before: Zone = parent.dir === 'row' ? 'right' : 'bottom'; // we sit after the sibling
  const after: Zone = parent.dir === 'row' ? 'left' : 'top'; // we sit before the sibling
  const cands: HomeCandidate[] = [];
  for (let d = 1; d < parent.children.length; d++) {
    for (const [i, zone] of [[idx - d, before], [idx + d, after]] as const) {
      const sibPanel = parent.children[i] ? panelsOf(parent.children[i])[0] : undefined;
      if (sibPanel) cands.push({ near: sibPanel, zone });
    }
  }
  if (cands.length === 0) return undefined;
  return { ...cands[0], ...(cands.length > 1 && { alt: cands.slice(1, 6) }) };
}

/** Drops panel `p` on the group that holds `target` (zone) — the core of drag and drop. No-op when p is target's only panel. */
export function movePanel(l: DockLayout, p: PanelId, target: PanelId, zone: Zone): DockLayout {
  if (p === target) return l;
  if (!locate(l.root, target)) return l;
  const homes = { ...l.homes };
  const hint = homeOf(l, p);
  if (hint) homes[p] = hint;
  let root = removePanel(l.root, p);
  const at = locate(root, target);
  if (!at) return l;
  root = insertAt(root, at.path, zone, p);
  return { ...finish(l, root), hidden: l.hidden.filter((x) => x !== p), floats: l.floats.filter((f) => f.panel !== p), homes };
}

/** Drops panel `p` at the outer edge of the whole workspace. */
export function movePanelToRoot(l: DockLayout, p: PanelId, zone: Exclude<Zone, 'tab'>): DockLayout {
  const homes = { ...l.homes };
  const hint = homeOf(l, p);
  if (hint) homes[p] = hint;
  const root = removePanel(l.root, p);
  const fresh = tabs(p);
  const { dir, before } = ZONE_DIR[zone];
  const next: Node = root
    ? { t: 'split', dir, sizes: before ? [0.22, 0.78] : [0.78, 0.22], children: before ? [fresh, root] : [root, fresh] }
    : fresh;
  return { ...finish(l, next), hidden: l.hidden.filter((x) => x !== p), floats: l.floats.filter((f) => f.panel !== p), homes };
}

/** Moves a tab to another position inside its own group. */
export function reorderTab(l: DockLayout, p: PanelId, beforePanel: PanelId | null): DockLayout {
  const at = locate(l.root, p);
  if (!at || !l.root) return l;
  const rest = at.node.panels.filter((x) => x !== p);
  const idx = beforePanel ? rest.indexOf(beforePanel) : -1;
  const panels = idx < 0 ? [...rest, p] : [...rest.slice(0, idx), p, ...rest.slice(idx)];
  return { ...l, root: replaceAt(l.root, at.path, { ...at.node, panels, active: p }) };
}

export function activateTab(l: DockLayout, p: PanelId): DockLayout {
  const at = locate(l.root, p);
  if (!at || !l.root || at.node.active === p) return l;
  return { ...l, root: replaceAt(l.root, at.path, { ...at.node, active: p }) };
}

export function hidePanel(l: DockLayout, p: PanelId): DockLayout {
  if (isHidden(l, p)) return l;
  const homes = { ...l.homes };
  let hint = homeOf(l, p);
  if (hint && hint.zone !== 'tab') {
    // A panel hidden earlier that waits at the same spot (same neighbour, same side) was already
    // there when this one sat further out: this one comes back next to it, so the old order holds.
    const same = l.hidden.filter((q) => {
      const h = l.homes[q];
      return h && h.near === hint!.near && h.zone === hint!.zone;
    });
    if (same.length > 0) {
      const own: HomeCandidate = { near: hint.near, zone: hint.zone };
      const cands: HomeCandidate[] = [...same.map((q) => ({ near: q, zone: hint!.zone })), own, ...(hint.alt ?? [])];
      hint = { ...cands[0], alt: cands.slice(1, 7) };
    }
  }
  if (hint) homes[p] = hint;
  return { ...finish(l, removePanel(l.root, p)), hidden: [...l.hidden, p], floats: l.floats.filter((f) => f.panel !== p), homes };
}

/** Puts a panel back into the main window, near where it was (or at the bottom). */
export function placeBack(l: DockLayout, p: PanelId): DockLayout {
  const base: DockLayout = { ...l, hidden: l.hidden.filter((x) => x !== p), floats: l.floats.filter((f) => f.panel !== p) };
  if (locate(base.root, p)) return base;
  const hint = l.homes[p];
  const pick = hint ? [hint, ...(hint.alt ?? [])].find((c) => locate(base.root, c.near)) : undefined;
  if (pick) return movePanel(base, p, pick.near, pick.zone);
  if (!base.root) return { ...base, root: tabs(p) };
  return movePanelToRoot(base, p, 'bottom');
}

export function showPanel(l: DockLayout, p: PanelId): DockLayout {
  if (isDetached(l, p)) return l; // already visible in its own window
  return placeBack(l, p);
}

export function togglePanel(l: DockLayout, p: PanelId): DockLayout {
  if (isDetached(l, p)) return hidePanel(l, p); // hides the window too
  return locate(l.root, p) ? hidePanel(l, p) : showPanel(l, p);
}

/** Takes a panel out of the tree into its own window (the host opens the window). */
export function detachPanel(l: DockLayout, p: PanelId, rect: Omit<FloatWin, 'panel'>): DockLayout {
  if (!DETACHABLE.includes(p)) return l;
  const homes = { ...l.homes };
  const hint = homeOf(l, p);
  if (hint) homes[p] = hint;
  const floats = [...l.floats.filter((f) => f.panel !== p), { panel: p, ...rect }];
  return { ...finish(l, removePanel(l.root, p)), hidden: l.hidden.filter((x) => x !== p), floats, homes };
}

export function updateFloat(l: DockLayout, p: PanelId, rect: Omit<FloatWin, 'panel'>): DockLayout {
  if (!isDetached(l, p)) return l;
  return { ...l, floats: l.floats.map((f) => (f.panel === p ? { panel: p, ...rect } : f)) };
}

export function setLocked(l: DockLayout, locked: boolean): DockLayout {
  return l.locked === locked ? l : { ...l, locked };
}

/** New share values for two neighbours of a split, e.g. after a splitter drag. */
export function setSizes(l: DockLayout, path: number[], sizes: number[]): DockLayout {
  const n = nodeAt(l.root, path);
  if (!l.root || !n || n.t !== 'split' || sizes.length !== n.children.length) return l;
  return { ...l, root: replaceAt(l.root, path, { ...n, sizes: normalizeSizes(sizes, sizes.length) }) };
}

// ------------------------------------------------------------------ drop zones

/**
 * Which drop zone the pointer is in, inside a group rectangle: the middle is a tab,
 * the outer quarter of each side splits. Pure so the geometry is testable.
 */
export function dropZone(rect: { x: number; y: number; width: number; height: number }, px: number, py: number, headerPx = GROUP_HEADER_PX): Zone {
  const rx = (px - rect.x) / Math.max(1, rect.width);
  const ry = (py - rect.y) / Math.max(1, rect.height);
  if (py - rect.y <= headerPx) return 'tab'; // over the tab strip
  const edge = 0.25;
  const dl = rx;
  const dr = 1 - rx;
  const dt = ry;
  const db = 1 - ry;
  const m = Math.min(dl, dr, dt, db);
  if (m >= edge) return 'tab';
  if (m === dl) return 'left';
  if (m === dr) return 'right';
  if (m === dt) return 'top';
  return 'bottom';
}

// ------------------------------------------------------------------ validation

function sanitizeNode(raw: unknown, seen: Set<PanelId>, depth: number): Node | null {
  if (!raw || typeof raw !== 'object' || depth > 8) return null;
  const r = raw as Record<string, unknown>;
  if (r.t === 'tabs') {
    const list = Array.isArray(r.panels) ? r.panels : [];
    const panels: PanelId[] = [];
    for (const x of list)
      if (isPanel(x) && !seen.has(x)) {
        seen.add(x);
        panels.push(x);
      }
    if (panels.length === 0) return null;
    return { t: 'tabs', panels, active: isPanel(r.active) && panels.includes(r.active) ? r.active : panels[0] };
  }
  if (r.t === 'split' && (r.dir === 'row' || r.dir === 'col') && Array.isArray(r.children)) {
    const kids: Node[] = [];
    const sizes: number[] = [];
    const rawSizes = Array.isArray(r.sizes) ? r.sizes : [];
    r.children.slice(0, 16).forEach((c, i) => {
      const n = sanitizeNode(c, seen, depth + 1);
      if (!n) return;
      kids.push(n);
      const s = rawSizes[i];
      sizes.push(typeof s === 'number' && Number.isFinite(s) && s > 0 ? s : 1);
    });
    if (kids.length === 0) return null;
    return { t: 'split', dir: r.dir, children: kids, sizes: normalizeSizes(sizes, kids.length) };
  }
  return null;
}

/**
 * Turns stored data into a valid layout: every panel appears exactly once (tree,
 * hidden or detached), unknown or duplicate entries are dropped, panels that
 * went missing are hidden-by-default restored to their default place.
 * Returns null when nothing usable is left (the caller uses defaultLayout()).
 */
export function sanitizeDockLayout(raw: unknown): DockLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1) return null;
  const seen = new Set<PanelId>();
  const floats: FloatWin[] = [];
  for (const f of Array.isArray(r.floats) ? r.floats.slice(0, 8) : []) {
    const o = f as Record<string, unknown>;
    if (!isPanel(o?.panel) || !DETACHABLE.includes(o.panel) || seen.has(o.panel)) continue;
    const nums = ['x', 'y', 'width', 'height'].map((k) => o[k]);
    if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) continue;
    const [x, y, width, height] = nums as number[];
    seen.add(o.panel);
    floats.push({ panel: o.panel, x: Math.round(x), y: Math.round(y), width: Math.min(8000, Math.max(200, Math.round(width))), height: Math.min(8000, Math.max(120, Math.round(height))) });
  }
  const hidden: PanelId[] = [];
  for (const h of Array.isArray(r.hidden) ? r.hidden : [])
    if (isPanel(h) && !seen.has(h)) {
      seen.add(h);
      hidden.push(h);
    }
  const root = prune(sanitizeNode(r.root, seen, 0));
  if (!root && floats.length === 0) return null; // nothing visible at all: broken
  const homes: Partial<Record<PanelId, HomeHint>> = {};
  if (r.homes && typeof r.homes === 'object')
    for (const [k, v] of Object.entries(r.homes as Record<string, unknown>)) {
      const h = v as Record<string, unknown>;
      if (isPanel(k) && h && isPanel(h.near) && ZONES.includes(String(h.zone))) {
        const alt: HomeCandidate[] = [];
        for (const a of Array.isArray(h.alt) ? h.alt.slice(0, 6) : []) {
          const c = a as Record<string, unknown>;
          if (c && isPanel(c.near) && ZONES.includes(String(c.zone))) alt.push({ near: c.near, zone: c.zone as Zone });
        }
        homes[k] = { near: h.near, zone: h.zone as Zone, ...(alt.length > 0 && { alt }) };
      }
    }
  const out: DockLayout = { v: 1, root, hidden, floats, locked: r.locked === true, homes };
  // A panel missing from everything (old version, edited file) is put back in the default way.
  let fixed = out;
  for (const p of PANEL_IDS) {
    if (seen.has(p) || panelsOf(fixed.root).includes(p)) continue;
    if (p === 'docks') fixed = { ...fixed, hidden: [...fixed.hidden, p] };
    else fixed = placeBack(fixed, p);
  }
  return fixed;
}

export function parseDockLayout(text: string | undefined | null): DockLayout | null {
  if (!text) return null;
  try {
    return sanitizeDockLayout(JSON.parse(text));
  } catch {
    return null;
  }
}

export function serializeDockLayout(l: DockLayout): string {
  return JSON.stringify(l);
}

/** Layout from a legacy (Phase 14) workspace: only the hidden-panel flags carry over. */
export function layoutFromLegacy(prefs: { hideScenes?: number; hideSources?: number; hideMixer?: number }): DockLayout {
  let l = defaultLayout();
  if (prefs.hideScenes) l = hidePanel(l, 'scenes');
  if (prefs.hideSources) l = hidePanel(l, 'sources');
  if (prefs.hideMixer) l = hidePanel(l, 'mixer');
  return l;
}

export function cloneLayout(l: DockLayout): DockLayout {
  return clone(l);
}
