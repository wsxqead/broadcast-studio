import { describe, expect, it } from 'vitest';
import type { EditorState, ItemTransform } from '../protocol/types';
import { initialState, reducer } from '../state/store';
import { changeParams, fieldValue, fmt } from './TransformPanel';

const tf: ItemTransform = {
  sceneId: 's',
  itemId: 3,
  name: 'img',
  x: 10,
  y: 20,
  scaleX: -0.5,
  scaleY: 0.5,
  rot: 0,
  width: 400,
  height: 200,
  sourceWidth: 800,
  sourceHeight: 400,
  crop: { left: 0, top: 4, right: 0, bottom: 0 },
  alignment: 5,
  boundsType: 0,
  boundsWidth: 0,
  boundsHeight: 0,
  flipH: true,
  flipV: false,
  locked: false,
  boundsAlignment: 0, cropToBounds: false, visible: true,
};

describe('transform panel values', () => {
  it('shows scale in percent without the flip sign and crop per edge', () => {
    expect(fieldValue(tf, 'scaleX')).toBe(50);
    expect(fieldValue(tf, 'top')).toBe(4);
    expect(fmt(1 / 3)).toBe('0.33');
  });

  it('keeps the aspect ratio and the flip when sizes change', () => {
    expect(changeParams(tf, 'width', 200, true)).toEqual({ width: 200, height: 100 });
    expect(changeParams(tf, 'height', 50, false)).toEqual({ height: 50 });
    expect(changeParams(tf, 'scaleX', 100, true)).toEqual({ scaleX: -1, scaleY: 1 });
    expect(changeParams(tf, 'scaleY', 25, false)).toEqual({ scaleY: 0.25 });
    expect(changeParams(tf, 'left', 7.6, true)).toEqual({ crop: { left: 8 } });
    expect(changeParams(tf, 'rot', 45, true)).toEqual({ rot: 45 });
  });
});

describe('editor state', () => {
  it('follows editor.state events and the engine snapshot', () => {
    const ed: EditorState = { mode: 'edit', snap: true, sceneId: 's', itemId: 3, canUndo: true, canRedo: false, undoLabel: 'move', snapDistance: 10, snapScreen: true, snapCenter: true, snapSources: true, safeAreas: false, spacing: false, also: [], redoLabel: '' };
    const s1 = reducer(initialState, { type: 'event', event: 'editor.state', data: ed });
    expect(s1.editor?.itemId).toBe(3);
    const s2 = reducer(s1, { type: 'hydrate', state: { ready: true, error: '', editor: { ...ed, itemId: 0 } } });
    expect(s2.editor?.itemId).toBe(0);
    // A transform event does not change the store (the panel reads it).
    expect(reducer(s2, { type: 'event', event: 'source.transformChanged', data: tf })).toBe(s2);
  });
});
