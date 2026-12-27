import { describe, expect, it } from 'vitest';
import { lagLevel, ratioText } from './StatsView';

describe('statistics text', () => {
  it('shows missed frames with a percentage', () => {
    expect(ratioText(0, 0)).toBe('-');
    expect(ratioText(3, 200)).toBe('3 / 200 (1.5%)');
  });
  it('levels at 1 % and 5 %', () => {
    expect(lagLevel(0, 100)).toBe('');
    expect(lagLevel(1, 100)).toBe('warn');
    expect(lagLevel(5, 100)).toBe('bad');
    expect(lagLevel(1, 0)).toBe('');
  });
});
