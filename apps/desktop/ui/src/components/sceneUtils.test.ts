import { describe, expect, it } from 'vitest';
import { colorToHex, hexToColor } from './PropertiesPanel';
import { nextName } from './ScenePanel';

describe('scene/source UI helpers (Phase 5.2)', () => {
  it('converts libobs 0xAABBGGRR colors to #rrggbb and back', () => {
    expect(colorToHex(0xff2040a0)).toBe('#a04020');
    expect(hexToColor('#a04020', 255)).toBe(0xff2040a0);
    expect(hexToColor('#000000', 0)).toBe(0);
    expect(hexToColor('#ffffff', 255)).toBe(0xffffffff);
    expect(colorToHex(hexToColor('#123456', 128))).toBe('#123456');
  });
  it('picks the first free default name', () => {
    expect(nextName((n) => `장면 ${n}`, [])).toBe('장면 1');
    expect(nextName((n) => `장면 ${n}`, ['장면 1', '장면 2', '장면 4'])).toBe('장면 3');
  });
});
