/**
 * Appearance and accessibility of this UI (WP2 bundle 4): text size, density,
 * high contrast and colour assist as attributes of <html>; theme/accessibility.css
 * holds the token overrides. The host settings are the truth; localStorage paints
 * the first frame and carries changes to panel windows.
 */
export interface Appearance {
  textScale: '90' | '100' | '115' | '130';
  density: 'compact' | 'normal' | 'comfortable';
  highContrast: boolean;
  colorAssist: boolean;
}

export const APPEARANCE_KEY = 'ui.appearance';
export const DEFAULT_APPEARANCE: Appearance = { textScale: '100', density: 'normal', highContrast: false, colorAssist: false };

const TEXT = ['90', '100', '115', '130'] as const;
const DENSITY = ['compact', 'normal', 'comfortable'] as const;

/** Unknown or missing values fall back to the default. */
export function cleanAppearance(value: unknown): Appearance {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    textScale: TEXT.find((x) => x === v.textScale) ?? DEFAULT_APPEARANCE.textScale,
    density: DENSITY.find((x) => x === v.density) ?? DEFAULT_APPEARANCE.density,
    highContrast: v.highContrast === true,
    colorAssist: v.colorAssist === true,
  };
}

export function storedAppearance(): Appearance {
  try {
    return cleanAppearance(JSON.parse(window.localStorage.getItem(APPEARANCE_KEY) ?? '{}'));
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

export function applyAppearance(a: Appearance): void {
  const d = document.documentElement.dataset;
  d.text = a.textScale;
  d.density = a.density;
  d.contrast = a.highContrast ? 'high' : 'normal';
  d.cvd = a.colorAssist ? 'on' : 'off';
}

export function saveAppearance(a: Appearance): void {
  window.localStorage.setItem(APPEARANCE_KEY, JSON.stringify(a));
  applyAppearance(a);
}
