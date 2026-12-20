// First-run wizard rules (Phase 14). Pure functions: what the wizard recommends
// and estimates. Everything here is a DESIGN PROPOSAL / ESTIMATE from the chosen
// settings, never a measurement: the engine does not measure the PC's encoding
// performance or the network (CLAUDE.md §4: no invented numbers shown as facts).

import type { EncoderCapability, PlatformInfo } from '../protocol/types';

export type Purpose = 'game' | 'talk' | 'lecture' | 'music' | 'other';
export type Shape = 'landscape' | 'portrait' | 'custom';

export const PURPOSES: readonly Purpose[] = ['game', 'talk', 'lecture', 'music', 'other'];

/** Encoder to suggest: a hardware encoder the runtime registered, else the CPU encoder. */
export function recommendEncoder(list: readonly EncoderCapability[] | undefined): { encoder: 'nvenc' | 'x264'; hardware: boolean } {
  const kinds = new Set((list ?? []).map((e) => e.kind));
  if (kinds.has('nvenc')) return { encoder: 'nvenc', hardware: true };
  return { encoder: 'x264', hardware: false };
}

/** Default canvas/output size for a shape. A CPU-only PC gets 720p (x264 at 1080p is heavy: estimate). */
export function defaultSize(shape: Exclude<Shape, 'custom'>, hardware: boolean): [number, number] {
  const [w, h] = hardware ? [1920, 1080] : [1280, 720];
  return shape === 'portrait' ? [h, w] : [w, h];
}

/** Default FPS: only a game on a hardware encoder gets 60; everything else 30. */
export function defaultFps(purpose: Purpose, hardware: boolean): number {
  return purpose === 'game' && hardware ? 60 : 30;
}

/**
 * Video bitrate (kbps) by pixel count and frame rate: common live-streaming
 * rules of thumb for H.264 CBR, not platform values (platforms are checked
 * separately and unverified ones say so). Orientation does not matter, only pixels.
 */
export function recommendBitrate(width: number, height: number, fps: number): number {
  const px = width * height;
  const high = fps >= 50;
  if (px <= 640 * 360) return 1000;
  if (px <= 854 * 480) return 1500;
  if (px <= 1280 * 720) return high ? 4500 : 3000;
  if (px <= 1920 * 1080) return high ? 6000 : 4500;
  if (px <= 2560 * 1440) return high ? 12000 : 9000;
  return high ? 20000 : 16000;
}

export const AUDIO_KBPS = 160; // the default audio bitrate of a new channel

/** Upload estimate in kbps: (video + audio) per channel, channels send independently. */
export function uploadEstimateKbps(videoKbps: number, channels: number, audioKbps = AUDIO_KBPS): number {
  return Math.max(0, channels) * (Math.max(0, videoKbps) + audioKbps);
}

/** Rule of thumb: keep the real upload speed 1.5x above the stream total (headroom for bursts and other traffic). */
export function headroomKbps(estimateKbps: number): number {
  return Math.ceil(estimateKbps * 1.5);
}

export interface PlatformWarning {
  code: 'fps_over' | 'height_over';
  a: number;
  b: number;
}

/** Limits only where the catalog holds a value read from an official page (0 = unverified: no check). */
export function platformWarnings(p: PlatformInfo | undefined, height: number, fps: number): PlatformWarning[] {
  const out: PlatformWarning[] = [];
  if (!p) return out;
  if (p.maxFps > 0 && fps > p.maxFps) out.push({ code: 'fps_over', a: p.maxFps, b: fps });
  if (p.maxHeight > 0 && height > p.maxHeight) out.push({ code: 'height_over', a: p.maxHeight, b: height });
  return out;
}

/** What the WebView itself reports about the PC (logical cores, GPU of the renderer). Not a benchmark. */
export interface HardwareHints {
  cores?: number;
  gpu?: string;
}

export function readHardwareHints(): HardwareHints {
  const out: HardwareHints = {};
  try {
    if (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) out.cores = navigator.hardwareConcurrency;
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    if (gl && ext) out.gpu = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)).replace(/^ANGLE \(|\)$/g, '');
  } catch {
    // not available: shown as "unknown"
  }
  return out;
}
