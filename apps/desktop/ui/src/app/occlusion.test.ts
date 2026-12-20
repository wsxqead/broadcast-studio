import { describe, expect, it } from 'vitest';
import { clampLayout, sanitizeLayout } from './layoutPrefs';
import { clipRects, getOcclusions, setOcclusion } from './occlusion';

describe('clipRects', () => {
  const preview = { x: 100, y: 100, width: 400, height: 300 };
  it('keeps only the part inside the preview', () => {
    expect(clipRects([{ x: 50, y: 80, width: 200, height: 100 }], preview)).toEqual([{ x: 100, y: 100, width: 150, height: 80 }]);
  });
  it('drops rectangles outside or touching the edge', () => {
    expect(clipRects([{ x: 0, y: 0, width: 100, height: 100 }, { x: 600, y: 100, width: 10, height: 10 }], preview)).toEqual([]);
  });
});

describe('occlusion registry', () => {
  it('adds and removes rectangles', () => {
    setOcclusion(901, { x: 1, y: 2, width: 3, height: 4 });
    expect(getOcclusions()).toContainEqual({ x: 1, y: 2, width: 3, height: 4 });
    setOcclusion(901, null);
    expect(getOcclusions()).not.toContainEqual({ x: 1, y: 2, width: 3, height: 4 });
  });
});

describe('layout prefs', () => {
  it('clamps to the allowed range', () => {
    expect(clampLayout('left', 10)).toBe(180);
    expect(clampLayout('split', 2)).toBe(0.85);
  });
  it('ignores unknown keys, wrong types and damaged data', () => {
    expect(sanitizeLayout({ left: 300, right: 'x', bottom: Number.NaN, other: 1 })).toEqual({ left: 300 });
    expect(sanitizeLayout(null)).toEqual({});
    expect(sanitizeLayout('garbage')).toEqual({});
  });
});

describe('layout prefs (Phase 14 panel row)', () => {
  it('keeps the new panel sizes and hide flags within their limits', () => {
    expect(sanitizeLayout({ scenesW: 9999, sourcesW: 10, controlsW: 300, hideMixer: 1, hideScenes: 5 })).toEqual({ scenesW: 560, sourcesW: 160, controlsW: 300, hideMixer: 1, hideScenes: 1 });
    expect(clampLayout('bottom', 1000)).toBe(480);
  });
});
