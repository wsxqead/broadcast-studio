import { describe, expect, it } from 'vitest';
import { cleanAppearance, DEFAULT_APPEARANCE } from './appearance';

describe('appearance', () => {
  it('falls back to the default for unknown values', () => {
    expect(cleanAppearance({ textScale: '400', density: 'x', highContrast: 'yes' })).toEqual(DEFAULT_APPEARANCE);
    expect(cleanAppearance(null)).toEqual(DEFAULT_APPEARANCE);
  });
  it('keeps valid values', () => {
    expect(cleanAppearance({ textScale: '130', density: 'compact', highContrast: true, colorAssist: true })).toEqual({ textScale: '130', density: 'compact', highContrast: true, colorAssist: true });
  });
});
