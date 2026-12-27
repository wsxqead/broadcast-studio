import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const css = read('./tokens.css');
const uiCss = read('../components/ui/ui.css');
const layoutCss = read('../layout.css');

// Reads theme/tokens.css and checks the design-system rules that can be checked
// without a browser: WCAG contrast of the text/fill pairs, and no raw colours in component CSS.

function theme(name: 'dark' | 'light'): Record<string, string> {
  const blocks = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => (name === 'dark' ? /:root,\s*\[data-theme='dark'\]/.test(m[1]) : m[1].includes(`[data-theme='${name}']`)));
  const vars: Record<string, string> = {};
  for (const b of blocks) for (const v of b[2].matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) vars[v[1]] = v[2].trim();
  return vars;
}

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// [foreground, background, minimum ratio]
const PAIRS: [string, string, number][] = [
  ['--color-text', '--color-surface', 4.5],
  ['--color-text', '--color-surface-2', 4.5],
  ['--color-text-muted', '--color-surface', 4.5],
  ['--color-text-muted', '--color-surface-2', 4.5],
  ['--color-accent-text', '--color-accent-fill', 4.5],
  ['--color-accent-fg', '--color-surface', 4.5],
  ['--color-on-fill', '--color-live-fill', 4.5],
  ['--color-on-fill', '--color-danger-fill', 4.5],
  ['--color-on-fill', '--color-success-fill', 4.5],
  ['--color-live', '--color-surface', 4.5],
  ['--color-danger', '--color-surface', 4.5],
  ['--color-warning', '--color-surface', 4.5],
  ['--color-success', '--color-surface', 4.5],
  ['--color-reconnect', '--color-surface', 4.5],
  ['--color-focus', '--color-surface', 3], // non-text UI component
  ['--color-border-strong', '--color-surface', 1.5],
];

describe('design tokens', () => {
  for (const name of ['dark', 'light'] as const) {
    const v = theme(name);
    it(`${name}: brand colour is the confirmed one`, () => {
      expect(v['--color-brand'].toLowerCase()).toBe(name === 'dark' ? '#4a67ff' : '#2845f5');
    });
    for (const [fg, bg, min] of PAIRS) {
      it(`${name}: ${fg} on ${bg} >= ${min}:1`, () => {
        expect(v[fg], fg).toMatch(/^#/);
        expect(v[bg], bg).toMatch(/^#/);
        expect(ratio(v[fg], v[bg])).toBeGreaterThanOrEqual(min);
      });
    }
  }
  it('both themes define the same colour tokens', () => {
    const colours = (t: Record<string, string>) => Object.keys(t).filter((k) => k.startsWith('--color-')).sort();
    expect(colours(theme('light'))).toEqual(colours(theme('dark')));
  });
  // The accessibility overrides keep the same text / fill pairs readable.
  const access = read('./accessibility.css');
  const block = (selector: string) => {
    const vars: Record<string, string> = {};
    const at = access.indexOf(`${selector} {`);
    for (const v of access.slice(at, access.indexOf('}', at)).matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) vars[v[1]] = v[2].trim();
    return vars;
  };
  for (const name of ['dark', 'light'] as const) {
    for (const extra of ["[data-contrast='high']", "[data-cvd='on']"]) {
      it(`${name} ${extra}: pairs stay readable`, () => {
        const v = { ...theme(name), ...block(`[data-theme='${name}']${extra}`) };
        for (const [fg, bg, min] of PAIRS) expect(ratio(v[fg], v[bg]), `${fg} on ${bg}`).toBeGreaterThanOrEqual(min);
      });
    }
  }
  it('component CSS has no raw colours and no shadow/blur/gradient', () => {
    for (const [f, source] of [['ui.css', uiCss], ['layout.css', layoutCss]]) {
      const text = source.replace(/\/\*[\s\S]*?\*\//g, '');
      expect(text, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(text, f).not.toMatch(/\brgba?\(/);
      expect(text, f).not.toMatch(/backdrop-filter|blur\(|gradient\(/);
      expect(text, f).not.toMatch(/box-shadow:\s*(?!none|var\(--shadow-popup\))/);
    }
  });
});
