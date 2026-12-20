import { describe, expect, it } from 'vitest';
import type { PlatformInfo } from '../protocol/types';
import { defaultFps, defaultSize, headroomKbps, platformWarnings, recommendBitrate, recommendEncoder, uploadEstimateKbps } from './onboarding';

describe('onboarding recommendations (estimates)', () => {
  it('prefers a hardware encoder the runtime registered, else x264', () => {
    expect(recommendEncoder([{ kind: 'x264', id: 'a', name: 'x' }, { kind: 'nvenc', id: 'b', name: 'y' }])).toEqual({ encoder: 'nvenc', hardware: true });
    expect(recommendEncoder([{ kind: 'x264', id: 'a', name: 'x' }])).toEqual({ encoder: 'x264', hardware: false });
    expect(recommendEncoder(undefined).hardware).toBe(false);
  });
  it('sizes by shape; CPU-only PCs get 720p', () => {
    expect(defaultSize('landscape', true)).toEqual([1920, 1080]);
    expect(defaultSize('portrait', true)).toEqual([1080, 1920]);
    expect(defaultSize('portrait', false)).toEqual([720, 1280]);
  });
  it('60 fps only for games on hardware', () => {
    expect(defaultFps('game', true)).toBe(60);
    expect(defaultFps('game', false)).toBe(30);
    expect(defaultFps('talk', true)).toBe(30);
  });
  it('bitrate depends on pixels and fps, not orientation', () => {
    expect(recommendBitrate(1920, 1080, 30)).toBe(4500);
    expect(recommendBitrate(1080, 1920, 30)).toBe(4500);
    expect(recommendBitrate(1920, 1080, 60)).toBe(6000);
    expect(recommendBitrate(1280, 720, 30)).toBe(3000);
    expect(recommendBitrate(3840, 2160, 30)).toBe(16000);
  });
  it('upload estimate adds audio per channel and headroom', () => {
    expect(uploadEstimateKbps(4500, 2)).toBe(2 * 4660);
    expect(uploadEstimateKbps(4500, 0)).toBe(0);
    expect(headroomKbps(4660)).toBe(6990);
  });
  it('warns only with verified platform limits', () => {
    const p = { maxFps: 30, maxHeight: 0 } as PlatformInfo;
    expect(platformWarnings(p, 1080, 60)).toEqual([{ code: 'fps_over', a: 30, b: 60 }]);
    expect(platformWarnings({ maxFps: 0, maxHeight: 0 } as PlatformInfo, 2160, 120)).toEqual([]);
    expect(platformWarnings(undefined, 1080, 60)).toEqual([]);
  });
});
