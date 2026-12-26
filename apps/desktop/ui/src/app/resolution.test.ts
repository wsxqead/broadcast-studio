import { describe, expect, it } from 'vitest';
import { PRESETS, describeSize, fitInside, keepAspect, orientation, presetsFor, ratioOf, sizeProblem, swap } from './resolution';

describe('resolution helpers', () => {
  it('every preset is valid for a canvas and keeps its ratio', () => {
    for (const p of PRESETS) {
      expect(sizeProblem(p.width, p.height, true), p.id).toBeNull(); // canvas limits (8K)
      expect(ratioOf(p.width, p.height), p.id).toBe(p.ratio);
    }
  });
  it('offers presets for every ratio family', () => {
    for (const r of ['16:9', '9:16', '1:1', '4:3', '21:9'] as const) expect(presetsFor(r).length).toBeGreaterThan(1);
  });
  it('swap turns landscape into portrait', () => {
    expect(swap(1920, 1080)).toEqual([1080, 1920]);
    expect(orientation(1080, 1920)).toBe('portrait');
    expect(orientation(1080, 1080)).toBe('square');
  });
  it('keeps the aspect ratio with even numbers', () => {
    expect(keepAspect('width', 1280, 1920, 1080)).toEqual([1280, 720]);
    expect(keepAspect('height', 720, 1920, 1080)).toEqual([1280, 720]);
    const [w, h] = keepAspect('width', 1001, 1920, 1080);
    expect(w % 2).toBe(0);
    expect(h % 2).toBe(0);
  });
  it('flags invalid sizes like the host does', () => {
    expect(sizeProblem(1081, 1920, true)).toBe('odd');
    expect(sizeProblem(8192, 4320, true)).toBeNull();
    expect(sizeProblem(16384, 8640, true)).toBe('range');
    expect(sizeProblem(7680, 4320, false)).toBe('range');
    expect(sizeProblem(7680, 4320, false, true)).toBeNull();
    expect(sizeProblem(4096, 4096, false)).toBe('pixels');
    expect(sizeProblem(100, 100, false)).toBe('range');
    expect(sizeProblem(1080, 1920, true)).toBeNull();
    expect(sizeProblem(2160, 3840, true)).toBeNull();
  });
  it('fits a size inside a limit', () => {
    expect(fitInside(3840, 2160, 1920, 1080)).toEqual([1920, 1080]);
    expect(fitInside(1280, 720, 1920, 1080)).toEqual([1280, 720]);
  });
  it('describes a size', () => {
    expect(describeSize(1080, 1920)).toBe('1080×1920 (9:16)');
    expect(describeSize(1000, 700)).toBe('1000×700');
  });
});
