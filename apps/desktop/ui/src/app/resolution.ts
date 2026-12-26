/**
 * Resolution helpers (Phase 13, D-95): presets by aspect ratio, swap, aspect-lock
 * arithmetic and the even-pixel / range rules. The host validates again
 * (video_rules.cpp); these only keep the form from offering invalid values.
 */
export type Orientation = 'landscape' | 'portrait' | 'square';
export type RatioId = '16:9' | '9:16' | '1:1' | '4:3' | '21:9';

export interface ResolutionPreset {
  id: string;
  ratio: RatioId;
  /** SD / HD / FHD / QHD / 4K ... (display label, language independent). */
  label: string;
  width: number;
  height: number;
}

/** Same limits as video_rules.hpp. */
export const LIMITS = { canvasMin: 240, outputMin: 144, max: 4096, maxPixels: 4096 * 2160, profileMax: 8192, profileMaxPixels: 8192 * 4320 } as const;

const L = (label: string, width: number, height: number): ResolutionPreset => ({ id: `${width}x${height}`, ratio: '16:9', label, width, height });
const P = (label: string, width: number, height: number): ResolutionPreset => ({ id: `${width}x${height}`, ratio: '9:16', label, width, height });

export const PRESETS: ResolutionPreset[] = [
  { ...L('SD 480p', 854, 480) },
  { ...L('HD 720p', 1280, 720) },
  { ...L('FHD 1080p', 1920, 1080) },
  { ...L('QHD 1440p', 2560, 1440) },
  { ...L('4K 2160p', 3840, 2160) },
  { ...P('SD', 480, 854) },
  { ...P('HD', 720, 1280) },
  { ...P('FHD', 1080, 1920) },
  { ...P('QHD', 1440, 2560) },
  { ...P('4K', 2160, 3840) },
  { ...L('8K 4320p', 7680, 4320) },
  { ...P('8K', 4320, 7680) },
  { id: '480x480', ratio: '1:1', label: 'SD', width: 480, height: 480 },
  { id: '720x720', ratio: '1:1', label: 'HD', width: 720, height: 720 },
  { id: '1080x1080', ratio: '1:1', label: 'FHD', width: 1080, height: 1080 },
  { id: '1440x1440', ratio: '1:1', label: 'QHD', width: 1440, height: 1440 },
  { id: '640x480', ratio: '4:3', label: 'SD', width: 640, height: 480 },
  { id: '960x720', ratio: '4:3', label: 'HD', width: 960, height: 720 },
  { id: '1440x1080', ratio: '4:3', label: 'FHD', width: 1440, height: 1080 },
  { id: '2880x2160', ratio: '4:3', label: '4K', width: 2880, height: 2160 },
  { id: '2560x1080', ratio: '21:9', label: 'UW FHD', width: 2560, height: 1080 },
  { id: '3440x1440', ratio: '21:9', label: 'UW QHD', width: 3440, height: 1440 },
];

export const RATIOS: RatioId[] = ['16:9', '9:16', '1:1', '4:3', '21:9'];

export const presetsFor = (ratio: RatioId): ResolutionPreset[] => PRESETS.filter((p) => p.ratio === ratio);

export function orientation(w: number, h: number): Orientation {
  if (Math.abs(w - h) * 100 <= Math.min(w, h)) return 'square';
  return w > h ? 'landscape' : 'portrait';
}

/** Ratio of a size when it matches a preset ratio within 3 %, else null. */
export function ratioOf(w: number, h: number): RatioId | null {
  if (w <= 0 || h <= 0) return null;
  const r = w / h;
  const known: [RatioId, number][] = [
    ['16:9', 16 / 9],
    ['9:16', 9 / 16],
    ['1:1', 1],
    ['4:3', 4 / 3],
    ['21:9', 21 / 9],
  ];
  return known.find(([, k]) => Math.abs(r - k) / r < 0.03)?.[0] ?? null;
}

export function swap(w: number, h: number): [number, number] {
  return [h, w];
}

const even = (n: number) => Math.round(n / 2) * 2;

/**
 * New width after the height changed while the aspect ratio is kept (and the
 * other way round). The result is rounded to an even number, as encoders need.
 */
export function keepAspect(changed: 'width' | 'height', value: number, w: number, h: number): [number, number] {
  if (w <= 0 || h <= 0 || value <= 0) return [w, h];
  return changed === 'width' ? [even(value), even((value * h) / w)] : [even((value * w) / h), even(value)];
}

export type SizeProblem = null | 'range' | 'odd' | 'pixels';

/** `profile`: the canvas or the profile output (up to 8K); otherwise a channel's encoded size (up to 4K). */
export function sizeProblem(w: number, h: number, canvas: boolean, profile: boolean = canvas): SizeProblem {
  const lo = canvas ? LIMITS.canvasMin : LIMITS.outputMin;
  const hi = profile ? LIMITS.profileMax : LIMITS.max;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < lo || h < lo || w > hi || h > hi) return 'range';
  if (w % 2 || h % 2) return 'odd';
  if (w * h > (profile ? LIMITS.profileMaxPixels : LIMITS.maxPixels)) return 'pixels';
  return null;
}

/** Largest preset-free size that fits inside (maxW x maxH) with the ratio of (w,h) kept, even-rounded. */
export function fitInside(w: number, h: number, maxW: number, maxH: number): [number, number] {
  const s = Math.min(maxW / w, maxH / h, 1);
  return [even(w * s), even(h * s)];
}

/** Display text such as "1080×1920 (9:16)". */
export function describeSize(w: number, h: number): string {
  const r = ratioOf(w, h);
  return `${w}×${h}${r ? ` (${r})` : ''}`;
}
