import { useEffect, useRef, useState } from 'react';
import { useApp } from '../app/context';
import { useOcclusion } from '../app/occlusion';
import { BridgeError } from '../protocol/bridge';
import type { Command, EditorState, EngineState, ItemTransform, OutputsData, SourceProperties, SourceType, SourcesData } from '../protocol/types';

/**
 * Diagnostics only (dev server, ?editorTest=1 or 2): Phase 5.3 preview editor
 * scenario through the real host. Mouse and keyboard input is *automated*:
 * diag.previewInput sends the same window messages a mouse/keyboard produces
 * to our own preview window (canvas coordinates converted by the host with the
 * current preview layout). Results go to the host log ("UI: EDITORTEST ...").
 * 1: selection, drag, snap, resize, rotate, crop, undo/redo, nudge, overlap,
 *    hidden/locked policy, actions, numeric edits, scene independence,
 *    window resize mapping, browser interaction mode, edits while streaming +
 *    recording (frame check of the recording is done afterwards with ffmpeg).
 * 2: after a restart: placements, lock and editor options restored.
 * Only color sources and the run folder's local browser page are used. Not translated (test tool).
 */
type Step = { name: string; ok: boolean; detail: string };
let started = false; // React StrictMode runs effects twice in dev

const VK = { esc: 0x1b, left: 0x25, up: 0x26, right: 0x27, down: 0x28, y: 0x59, z: 0x5a };
const CANVAS_W = 1920;
const CANVAS_H = 1080;

/** Box center of a top-left aligned item (rotation and flip included). */
export function center(tf: ItemTransform): { x: number; y: number } {
  const r = (tf.rot * Math.PI) / 180;
  const w = (tf.width * Math.sign(tf.scaleX || 1)) / 2;
  const h = (tf.height * Math.sign(tf.scaleY || 1)) / 2;
  return { x: tf.x + w * Math.cos(r) - h * Math.sin(r), y: tf.y + w * Math.sin(r) + h * Math.cos(r) };
}

export function EditorTest({ mode }: { mode: number }) {
  const { bridge } = useApp();
  const [steps, setSteps] = useState<Step[]>([]);
  const [done, setDone] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOcclusion(ref, true);

  useEffect(() => {
    if (started) return;
    started = true;
    const log: Step[] = [];
    const say = (text: string) => bridge.request('diag.log', { text: text.slice(0, 1900) }).catch(() => undefined);
    const add = (name: string, ok: boolean, detail = '') => {
      log.push({ name, ok, detail });
      setSteps([...log]);
      void say(`EDITORTEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
    };
    const req = <T,>(cmd: Command, params: Record<string, unknown> = {}) => bridge.request<T>(cmd, params, 30000);
    const refused = async (name: string, cmd: Command, params: Record<string, unknown>, reason: string) => {
      try {
        await req(cmd, params);
        add(name, false, 'accepted');
      } catch (e) {
        const m = e instanceof BridgeError ? e.message : String(e);
        add(name, m.startsWith(`${reason}|`), m);
      }
    };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const state = () => req<EngineState>('engine.getState');
    const editor = async () => (await state()).editor as EditorState;
    const waitFor = async (pred: () => Promise<boolean>, tries = 40, ms = 100) => {
      for (let i = 0; i < tries; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- polling the engine on purpose
        if (await pred()) return true;
        // eslint-disable-next-line no-await-in-loop
        await sleep(ms);
      }
      return false;
    };
    const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
    const f1 = (n: number) => n.toFixed(1);
    const desc = (t: ItemTransform) => `x=${f1(t.x)} y=${f1(t.y)} w=${f1(t.width)} h=${f1(t.height)} rot=${f1(t.rot)} crop=${t.crop.left},${t.crop.top},${t.crop.right},${t.crop.bottom}`;

    // Input helpers (automated input through our own preview window).
    const mouse = (kind: 'down' | 'move' | 'up', x: number, y: number, mods: { shift?: boolean; ctrl?: boolean; alt?: boolean; button?: number } = {}) =>
      req('diag.previewInput', { kind, x, y, button: mods.button ?? 0, shift: !!mods.shift, ctrl: !!mods.ctrl, alt: !!mods.alt });
    const key = (vk: number, mods: { shift?: boolean; ctrl?: boolean } = {}) => req('diag.previewInput', { key: vk, shift: !!mods.shift, ctrl: !!mods.ctrl });
    const drag = async (pts: [number, number][], mods: { shift?: boolean; ctrl?: boolean; alt?: boolean } = {}) => {
      await mouse('down', pts[0][0], pts[0][1], mods);
      for (const [x, y] of pts.slice(1)) {
        // eslint-disable-next-line no-await-in-loop -- input order matters
        await mouse('move', x, y, mods);
      }
      const [lx, ly] = pts[pts.length - 1];
      await mouse('up', lx, ly, mods);
    };
    const click = async (x: number, y: number, mods: { alt?: boolean } = {}) => {
      await mouse('down', x, y, mods);
      await mouse('up', x, y, mods);
    };
    // Canvas units per CSS pixel and the pointer tolerance at the current preview size.
    const geometry = async () => {
      const d = await req<{ previewWidth: number; previewHeight: number; scale: number; maxError: number; overlayDraws: number; framesDrawn: number }>('diag.checkBoxes');
      const view = Math.min(d.previewWidth / CANVAS_W, d.previewHeight / CANVAS_H);
      const perPx = view > 0 ? 1 / view : 1;
      return { ...d, perPx, perCss: perPx * d.scale, tol: 2 * perPx + 0.5 };
    };

    const scenario1 = async () => {
      const types = (await req<{ types: SourceType[] }>('source.types')).types;
      const colorType = types.find((x) => x.category === 'color')!.id;
      const browserType = types.find((x) => x.category === 'browser')!.id;
      const htmlPath = String(
        ((await req<SourceProperties>('source.getProperties', { sourceId: 'browser' })).properties.find((p) => p.name === 'local_file') as { value: string } | undefined)?.value ?? '',
      );

      // ---- scene with known content: black background, two overlapping colors, a local browser page
      const { sceneId: sc } = await req<{ sceneId: string }>('scene.create', { name: 'E-1' });
      await req('scene.select', { sceneId: sc });
      const mk = (name: string, color: number, w: number, h: number) =>
        req<{ sourceId: string; itemId: number }>('source.create', { sceneId: sc, type: colorType, name, settings: { color, width: w, height: h } });
      const bg = await mk('E-bg', 0xff000000, CANVAS_W, CANVAS_H);
      const a = await mk('E-A', 0xff2020d0, 400, 200);
      const b = await mk('E-B', 0xff20c020, 400, 200);
      const br = await req<{ sourceId: string; itemId: number }>('source.create', {
        sceneId: sc,
        type: browserType,
        name: 'E-page',
        settings: { is_local_file: true, local_file: htmlPath, width: 640, height: 360 },
      });
      const tf = (itemId: number, sceneId = sc) => req<ItemTransform>('source.getTransform', { sceneId, itemId });
      const set = (itemId: number, p: Record<string, unknown>, sceneId = sc) => req<ItemTransform>('source.setTransform', { sceneId, itemId, ...p });
      const sized = await waitFor(async () => (await tf(a.itemId)).sourceWidth === 400 && (await tf(br.itemId)).sourceWidth === 640);
      add('setup: scene E-1 with color and browser sources (sizes known)', sized);
      await set(a.itemId, { x: 200, y: 200 });
      await set(b.itemId, { x: 1300, y: 100 }); // away from A until the overlap step
      await set(br.itemId, { x: 1100, y: 600 });
      // Source snapping would pull the dragged items to each other (wp2/edit-canvas.mjs checks it).
      await req('editor.set', { mode: 'edit', snap: true, snapSources: false });
      let g = await geometry();
      add('editor: edit mode, snap on, preview geometry', (await editor()).mode === 'edit' && g.previewWidth > 0, `preview ${g.previewWidth}x${g.previewHeight} dpi ${g.scale} canvas/px ${g.perPx.toFixed(3)}`);
      await sleep(300);

      // ---- selection
      await click(300, 300);
      let ed = await editor();
      add('click selects the item under the pointer', ed.itemId === a.itemId && ed.sceneId === sc, `itemId ${ed.itemId}`);
      await key(VK.esc);
      add('Escape clears the selection', (await editor()).itemId === 0);
      await req('editor.select', { sceneId: sc, itemId: a.itemId });
      add('editor.select (source list) selects on the preview', (await editor()).itemId === a.itemId);

      // ---- drag move: one transform event and one undo step at the end
      let tfEvents = 0;
      const offTf = bridge.on('source.transformChanged', () => {
        tfEvents += 1;
      });
      await mouse('down', 300, 250);
      for (const [x, y] of [
        [350, 280],
        [420, 310],
        [450, 330],
      ]) {
        // eslint-disable-next-line no-await-in-loop
        await mouse('move', x, y);
      }
      await sleep(150);
      const duringDrag = tfEvents;
      await mouse('up', 450, 330);
      await sleep(150);
      let t = await tf(a.itemId);
      ed = await editor();
      add('drag moves the item by the pointer delta', near(t.x, 350, g.tol) && near(t.y, 280, g.tol), desc(t));
      add('no messages to the UI while dragging, one at the end', duringDrag === 0 && tfEvents === 1, `during ${duringDrag}, after ${tfEvents}`);
      add('a drag is one undo step (move)', ed.canUndo && ed.undoLabel === 'move');
      const ax = t.x;
      const ay = t.y;

      // ---- snapping
      await drag([
        [550, 380],
        [400, 380],
        [550 + (5 - ax), 380],
      ]);
      t = await tf(a.itemId);
      add('snap: left edge snaps to the canvas edge', t.x === 0, desc(t));
      await req('editor.undo');
      await drag(
        [
          [550, 380],
          [400, 380],
          [550 + (5 - ax), 380],
        ],
        { ctrl: true },
      );
      t = await tf(a.itemId);
      add('snap: Ctrl suspends snapping', near(t.x, 5, g.tol), desc(t));
      await req('editor.undo');
      await req('editor.set', { snap: false });
      await drag([
        [550, 380],
        [400, 380],
        [550 + (5 - ax), 380],
      ]);
      t = await tf(a.itemId);
      add('snap off: no snapping', near(t.x, 5, g.tol), desc(t));
      await req('editor.undo');
      await req('editor.set', { snap: true });
      t = await tf(a.itemId);
      add('undo restores the position', near(t.x, ax, 0.01) && near(t.y, ay, 0.01), desc(t));

      // ---- resize (corner keeps aspect, Shift free, edge one axis)
      await drag([
        [ax + 400, ay + 200],
        [ax + 500, ay + 250],
        [ax + 600, ay + 300],
      ]);
      t = await tf(a.itemId);
      add('corner handle: resize keeping aspect, opposite corner stays', near(t.width, 600, 3 * g.tol) && near(t.height, 300, 2 * g.tol) && near(t.x, ax, 0.01) && near(t.y, ay, 0.01), desc(t));
      await drag(
        [
          [ax + 600, ay + 300],
          [ax + 650, ay + 310],
          [ax + 700, ay + 320],
        ],
        { shift: true },
      );
      t = await tf(a.itemId);
      add('Shift: free resize', near(t.width, 700, 2 * g.tol) && near(t.height, 320, 2 * g.tol), desc(t));
      const hBefore = t.height;
      await drag([
        [ax + 700, ay + 160],
        [ax + 680, ay + 160],
        [ax + 650, ay + 160],
      ]);
      t = await tf(a.itemId);
      add('edge handle: one axis only', near(t.width, 650, 2 * g.tol) && near(t.height, hBefore, 0.01), desc(t));
      for (let i = 0; i < 3; i += 1) {
        // eslint-disable-next-line no-await-in-loop
        await req('editor.undo');
      }
      t = await tf(a.itemId);
      add('three undos restore the size', near(t.width, 400, 0.01) && near(t.height, 200, 0.01), desc(t));

      // ---- rotate with the handle above the top edge
      g = await geometry();
      const c0 = center(t);
      const handleY = ay - 24 * g.perCss;
      await drag([
        [c0.x, handleY],
        [c0.x + 150, c0.y - 150],
        [c0.x + 300, c0.y],
      ]);
      t = await tf(a.itemId);
      const c1 = center(t);
      add('rotation handle: 90° around the center', near(t.rot, 90, 1) && near(c1.x, c0.x, 1) && near(c1.y, c0.y, 1), `${desc(t)} center ${f1(c1.x)},${f1(c1.y)}`);
      await req('editor.undo');

      // ---- crop with Alt + edge handles
      await drag(
        [
          [ax + 400, ay + 100],
          [ax + 350, ay + 100],
          [ax + 300, ay + 100],
        ],
        { alt: true },
      );
      t = await tf(a.itemId);
      add('Alt + right handle crops the right edge', near(t.crop.right, 100, 2 * g.tol) && near(t.x, ax, 0.01), desc(t));
      const rightEdge = t.x + t.width;
      await drag(
        [
          [ax, ay + 100],
          [ax + 25, ay + 100],
          [ax + 50, ay + 100],
        ],
        { alt: true },
      );
      t = await tf(a.itemId);
      add('Alt + left handle crops the left edge, right edge stays', near(t.crop.left, 50, 2 * g.tol) && near(t.x + t.width, rightEdge, 1), desc(t));

      // ---- undo / redo (commands and keys)
      await req('editor.undo');
      t = await tf(a.itemId);
      add('editor.undo', t.crop.left === 0 && t.crop.right > 0, desc(t));
      await req('editor.redo');
      t = await tf(a.itemId);
      add('editor.redo', t.crop.left > 0, desc(t));
      await key(VK.z, { ctrl: true });
      t = await tf(a.itemId);
      add('Ctrl+Z on the preview', t.crop.left === 0, desc(t));
      await key(VK.y, { ctrl: true });
      t = await tf(a.itemId);
      add('Ctrl+Y on the preview', t.crop.left > 0, desc(t));
      await req('editor.undo');
      await req('editor.undo');
      t = await tf(a.itemId);
      add('crop undone', t.crop.left === 0 && t.crop.right === 0, desc(t));

      // ---- arrow keys: 1 px (Shift 10 px), a burst is one undo step
      await key(VK.right);
      await key(VK.right);
      await key(VK.right);
      await key(VK.down, { shift: true });
      t = await tf(a.itemId);
      add('arrow keys nudge 1 px, Shift 10 px', near(t.x, ax + 3, 0.01) && near(t.y, ay + 10, 0.01), desc(t));
      await req('editor.undo');
      t = await tf(a.itemId);
      add('a burst of arrow presses is one undo step', near(t.x, ax, 0.01) && near(t.y, ay, 0.01), desc(t));

      // ---- our box math equals libobs' box transform (rotated, flipped, cropped)
      await set(a.itemId, { x: 200, y: 200, rot: 30, crop: { left: 10, top: 5, right: 20, bottom: 0 } });
      await req('source.transformAction', { sceneId: sc, itemId: a.itemId, action: 'flipH' });
      await sleep(200); // libobs applies a crop change on the next frame
      g = await geometry();
      add('editor box == libobs box transform (rotated, flipped, cropped)', g.maxError < 0.6, `max error ${g.maxError.toFixed(3)} px`);
      await req('source.transformAction', { sceneId: sc, itemId: a.itemId, action: 'reset' });
      await set(a.itemId, { x: 200, y: 200 });

      // ---- overlapping sources: top first, Alt+click goes below (B over A from here to the hidden step)
      await set(b.itemId, { x: 400, y: 300 });
      await click(500, 350);
      add('overlap: click selects the top item', (await editor()).itemId === b.itemId);
      await click(500, 350, { alt: true });
      add('overlap: Alt+click selects the item below', (await editor()).itemId === a.itemId);
      await click(500, 350, { alt: true });
      ed = await editor();
      add('overlap: Alt+click cycles (next below the background wraps)', ed.itemId === bg.itemId || ed.itemId === b.itemId, `itemId ${ed.itemId}`);

      // ---- hidden items are not picked on the preview (still selectable from the list)
      await req('source.setVisible', { sceneId: sc, itemId: b.itemId, visible: false });
      await click(500, 350);
      add('hidden item is not picked by a click', (await editor()).itemId === a.itemId);
      await req('editor.select', { sceneId: sc, itemId: b.itemId });
      add('hidden item can be selected from the source list', (await editor()).itemId === b.itemId);
      await req('source.setVisible', { sceneId: sc, itemId: b.itemId, visible: true });
      await set(b.itemId, { x: 1300, y: 100 });

      // ---- lock
      await req('source.setLocked', { sceneId: sc, itemId: a.itemId, locked: true });
      await req('editor.select', { sceneId: sc, itemId: a.itemId });
      await drag([
        [300, 250],
        [350, 300],
        [400, 350],
      ]);
      await key(VK.right);
      t = await tf(a.itemId);
      add('locked: drag and arrow keys do not move it', t.x === 200 && t.y === 200 && t.locked, desc(t));
      await refused('locked: numeric edit refused', 'source.setTransform', { sceneId: sc, itemId: a.itemId, x: 0 }, 'locked');
      await refused('locked: action refused', 'source.transformAction', { sceneId: sc, itemId: a.itemId, action: 'fit' }, 'locked');
      await req('source.setLocked', { sceneId: sc, itemId: a.itemId, locked: false });

      // ---- actions
      const act = async (action: string) => {
        await req('source.transformAction', { sceneId: sc, itemId: a.itemId, action });
        return tf(a.itemId);
      };
      t = await act('fit');
      let c = center(t);
      add('fit to screen', near(t.width, 1920, 0.1) && near(t.height, 960, 0.1) && near(c.x, 960, 0.5) && near(c.y, 540, 0.5), desc(t));
      t = await act('fill');
      add('fill screen', near(t.width, 2160, 0.1) && near(t.height, 1080, 0.1), desc(t));
      t = await act('stretch');
      add('stretch to screen', near(t.width, 1920, 0.1) && near(t.height, 1080, 0.1) && near(t.x, 0, 0.5) && near(t.y, 0, 0.5), desc(t));
      t = await act('reset');
      add('reset', t.x === 0 && t.y === 0 && t.scaleX === 1 && t.scaleY === 1 && t.rot === 0, desc(t));
      t = await act('center');
      c = center(t);
      add('center on screen', near(c.x, 960, 0.5) && near(c.y, 540, 0.5), desc(t));
      await set(a.itemId, { x: 100, y: 100 });
      t = await act('centerH');
      c = center(t);
      add('center horizontally', near(c.x, 960, 0.5) && near(c.y, 200, 0.5), desc(t));
      t = await act('centerV');
      c = center(t);
      add('center vertically', near(c.x, 960, 0.5) && near(c.y, 540, 0.5), desc(t));
      t = await act('flipH');
      const cf = center(t);
      add('flip horizontally keeps the center', t.flipH && near(cf.x, 960, 0.5) && near(cf.y, 540, 0.5), desc(t));
      t = await act('flipV');
      add('flip vertically', t.flipV);
      t = await act('rotateCw');
      add('rotate 90° clockwise', near(t.rot, 90, 0.01), desc(t));
      t = await act('rotateCcw');
      add('rotate 90° counter-clockwise', near(t.rot, 0, 0.01), desc(t));
      await act('reset');

      // ---- numeric edits
      t = await set(a.itemId, { x: 123, y: 45, rot: 30, crop: { left: 10 }, width: 300 });
      add('numeric: position, rotation, crop, width', t.x === 123 && t.y === 45 && near(t.rot, 30, 0.01) && t.crop.left === 10 && near(t.width, 300, 0.01), desc(t));
      t = await set(a.itemId, { rot: -90 });
      add('numeric: angle normalized', near(t.rot, 270, 0.01), desc(t));
      await refused('numeric: zero scale refused', 'source.setTransform', { sceneId: sc, itemId: a.itemId, scaleX: 0 }, 'invalid_value');
      await refused('numeric: crop of the whole source refused', 'source.setTransform', { sceneId: sc, itemId: a.itemId, crop: { left: 200, right: 200 } }, 'invalid_value');
      await refused('action: unknown name refused', 'source.transformAction', { sceneId: sc, itemId: a.itemId, action: 'explode' }, 'invalid_value');
      await act('reset');
      await set(a.itemId, { x: 200, y: 200 });

      // ---- placements are per scene: a duplicated scene shares the sources, not the placement
      const { sceneId: sc2 } = await req<{ sceneId: string }>('scene.duplicate', { sceneId: sc, name: 'E-2' });
      const items2 = (await req<SourcesData>('source.list', { sceneId: sc2 })).items;
      const a2 = items2.find((i) => i.sourceId === a.sourceId)!;
      t = await tf(a2.itemId, sc2);
      add('scene duplicate keeps the placement', t.x === 200 && t.y === 200 && a2.uses >= 2, `${desc(t)} uses ${a2.uses}`);
      await set(a2.itemId, { x: 100, y: 100, rot: 10 }, sc2);
      const t1 = await tf(a.itemId);
      add('same source, independent placement per scene', t1.x === 200 && t1.rot === 0, `E-1 ${desc(t1)}`);

      // ---- window size changes: pointer mapping follows the preview layout
      for (const [w, h, dx, dy] of [
        [1280, 800, 60, 40],
        [1600, 1000, -60, -40],
      ]) {
        // eslint-disable-next-line no-await-in-loop
        await req('diag.resizeWindow', { width: w, height: h });
        // eslint-disable-next-line no-await-in-loop
        await sleep(900);
        // eslint-disable-next-line no-await-in-loop
        g = await geometry();
        // eslint-disable-next-line no-await-in-loop
        const before = await tf(a.itemId);
        // eslint-disable-next-line no-await-in-loop
        await drag([
          [300, 300],
          [300 + dx / 2, 300 + dy / 2],
          [300 + dx, 300 + dy],
        ]);
        // eslint-disable-next-line no-await-in-loop
        const after = await tf(a.itemId);
        // eslint-disable-next-line no-await-in-loop
        const sel = (await editor()).itemId;
        add(
          `window ${w}x${h}: drag maps to canvas`,
          sel === a.itemId && near(after.x - before.x, dx, g.tol) && near(after.y - before.y, dy, g.tol),
          `preview ${g.previewWidth}x${g.previewHeight}, moved ${f1(after.x - before.x)},${f1(after.y - before.y)}`,
        );
      }
      await set(a.itemId, { x: 200, y: 200 });

      // ---- interaction mode: clicks go to the browser source (also rotated), not to the editor
      const pointers: { forwardedToBrowser?: boolean }[] = [];
      const offPtr = bridge.on('preview.pointer', (p) => {
        if (p.kind === 'down' && p.button === 0) pointers.push(p);
      });
      await req('editor.set', { mode: 'interact' });
      await req('editor.select', { sceneId: sc, itemId: a.itemId });
      await click(1100 + 320, 600 + 180);
      await sleep(100);
      add('interact mode: click goes to the browser page, selection unchanged', pointers[0]?.forwardedToBrowser === true && (await editor()).itemId === a.itemId);
      await set(br.itemId, { rot: 90 });
      const cb = center(await tf(br.itemId));
      await click(cb.x, cb.y);
      await click(1800, 60); // background only
      await sleep(100);
      add('interact mode: rotated page receives clicks, background does not', pointers[1]?.forwardedToBrowser === true && !pointers[2]?.forwardedToBrowser, JSON.stringify(pointers.slice(1)));
      await req('editor.set', { mode: 'edit' });
      await click(cb.x, cb.y);
      await sleep(100);
      add('edit mode: the same click selects instead of forwarding', !pointers[3]?.forwardedToBrowser && (await editor()).itemId === br.itemId);
      offPtr();
      await set(br.itemId, { rot: 0 });

      // ---- edits while streaming + recording; selection overlay must not reach the outputs
      const outs = await req<OutputsData>('output.list');
      const out = outs.outputs.find((o) => o.name === 'Local A') ?? outs.outputs[0];
      await req('output.start', { id: out.id });
      await req('recording.start');
      const recStart = Date.now();
      const live = await waitFor(async () => {
        const o = await req<OutputsData>('output.list');
        return o.outputs.find((x) => x.id === out.id)?.state === 'Streaming' && o.recording?.state === 'Streaming';
      }, 100);
      add('live: Local A streaming + recording', live);
      if (live) {
        await set(a.itemId, { x: 600, y: 300 });
        await req('editor.select', { sceneId: sc, itemId: a.itemId });
        const draws0 = (await geometry()).overlayDraws;
        await sleep(3000); // A selected and still: handles drawn on the preview around (600..1000, 300..500)
        const draws1 = (await geometry()).overlayDraws;
        const quietFrom = (Date.now() - recStart) / 1000;
        void say(`EDITORTEST OVERLAY-CHECK recordingSeconds=${(quietFrom - 1.5).toFixed(1)} rotateHandle=800,${(300 - 24 * g.perCss).toFixed(0)} topEdge=300 cssToCanvas=${g.perCss.toFixed(2)}`);
        add('live: selection overlay drawn on the preview', draws1 - draws0 > 60, `${draws1 - draws0} overlay frames in 3 s`);
        try {
          await drag([
            [800, 400],
            [850, 420],
            [900, 440],
          ]);
          await drag([
            [1100, 600],
            [1150, 620],
            [1200, 650],
          ]);
          await req('source.transformAction', { sceneId: sc, itemId: a.itemId, action: 'flipH' });
          await req('editor.undo');
          await key(VK.left, { shift: true });
          await req('source.setTransform', { sceneId: sc, itemId: b.itemId, rot: 20 });
          add('live: mouse, key and numeric edits accepted', true);
        } catch (e) {
          add('live: mouse, key and numeric edits accepted', false, e instanceof Error ? e.message : String(e));
        }
        await sleep(2500);
        const o = await req<OutputsData>('output.list');
        const ao = o.outputs.find((x) => x.id === out.id);
        add(
          'live: output and recording kept running, no drops',
          ao?.state === 'Streaming' && o.recording?.state === 'Streaming' && (ao?.droppedFrames ?? 1) === 0,
          `A ${ao?.state} dropped ${ao?.droppedFrames}, REC ${o.recording?.state} ${o.recording?.frames} frames`,
        );
        void say(`EDITORTEST RECORDING ${o.recording?.path ?? ''}`);
      }
      await req('output.stop', { id: out.id });
      await req('recording.stop');
      add(
        'live: stopped',
        await waitFor(async () => {
          const o = await req<OutputsData>('output.list');
          return o.outputs.find((x) => x.id === out.id)?.state === 'Idle' && o.recording?.state === 'Idle';
        }, 400),
      );
      offTf();

      // ---- final state for the restart check (scenario 2)
      await req('editor.select', { sceneId: sc, itemId: 0 });
      await set(a.itemId, { x: 640, y: 360, rot: 15, scaleX: 0.5, scaleY: 0.75, crop: { left: 20, top: 10, right: 0, bottom: 0 } });
      await req('source.setLocked', { sceneId: sc, itemId: b.itemId, locked: true });
      await req('editor.set', { snap: false });
      await sleep(1800); // collection saved within a second; workspace after 400 ms
    };

    const scenario2 = async () => {
      const st = await state();
      const sc = st.scenes?.scenes.find((s) => s.name === 'E-1')?.id ?? '';
      const sc2 = st.scenes?.scenes.find((s) => s.name === 'E-2')?.id ?? '';
      add('restored: scenes E-1 and E-2, E-1 on air', !!sc && !!sc2 && st.scenes?.currentSceneId === sc);
      const items = (await req<SourcesData>('source.list', { sceneId: sc })).items;
      const a = items.find((i) => i.name === 'E-A');
      const b = items.find((i) => i.name === 'E-B');
      const t = await req<ItemTransform>('source.getTransform', { sceneId: sc, itemId: a?.itemId ?? 0 });
      add(
        'restored: position, scale, rotation, crop',
        t.x === 640 && t.y === 360 && Math.abs(t.rot - 15) < 1e-3 && Math.abs(t.scaleX - 0.5) < 1e-6 && Math.abs(t.scaleY - 0.75) < 1e-6 && t.crop.left === 20 && t.crop.top === 10,
        `x=${t.x} y=${t.y} rot=${t.rot} scale=${t.scaleX},${t.scaleY} crop=${t.crop.left},${t.crop.top}`,
      );
      add('restored: lock state', !!b?.locked && !a?.locked);
      const a2 = (await req<SourcesData>('source.list', { sceneId: sc2 })).items.find((i) => i.name === 'E-A');
      const t2 = await req<ItemTransform>('source.getTransform', { sceneId: sc2, itemId: a2?.itemId ?? 0 });
      add('restored: the other scene keeps its own placement', t2.x === 100 && t2.y === 100 && Math.abs(t2.rot - 10) < 1e-3, `x=${t2.x} y=${t2.y} rot=${t2.rot}`);
      await sleep(500); // workspace editor options are applied after engine.ready
      const ed = (await state()).editor;
      add('restored: editor options (snap off, edit mode)', ed?.snap === false && ed?.mode === 'edit', JSON.stringify(ed));
      add('restored: undo history starts empty', ed?.canUndo === false);
    };

    void (mode === 2 ? scenario2() : scenario1())
      .catch((e: unknown) => add('scenario error', false, e instanceof Error ? e.message : String(e)))
      .finally(() => {
        const failed = log.filter((s) => !s.ok).length;
        void say(`EDITORTEST RESULT mode=${mode} passed=${log.length - failed}/${log.length}`).then(() => {
          setDone(true);
          if (new URLSearchParams(window.location.search).get('autoQuit') === '1') void bridge.request('app.quit', { confirmed: true }).catch(() => undefined);
        });
      });
  }, [bridge, mode]);

  const failed = steps.filter((s) => !s.ok).length;
  return (
    <div className="scene-test small mono" ref={ref} data-testid="editor-test">
      <strong>
        editorTest {mode}: {done ? `done, ${steps.length - failed}/${steps.length} passed` : 'running…'}
      </strong>
      {steps.slice(-12).map((s, i) => (
        <div key={i} className={s.ok ? '' : 'output__error'}>
          {s.ok ? 'PASS' : 'FAIL'} {s.name}
        </div>
      ))}
    </div>
  );
}
