import { describe, expect, it } from 'vitest';
import { pickEncoder } from './encoderPick';

const encoders = [
  { id: 'obs_x264', kind: 'x264' },
  { id: 'obs_nvenc_h264_tex', kind: 'nvenc' },
];
const row = (id: string, skippedFrames: number, ok = true) => ({ id, ok, frames: 200, skippedFrames });

describe('encoder pick', () => {
  it('prefers a hardware encoder without skipped frames', () => {
    expect(pickEncoder([row('obs_x264', 0), row('obs_nvenc_h264_tex', 0)], encoders)).toBe('obs_nvenc_h264_tex');
  });
  it('falls back to software and gives nothing when all skip', () => {
    expect(pickEncoder([row('obs_x264', 0), row('obs_nvenc_h264_tex', 3)], encoders)).toBe('obs_x264');
    expect(pickEncoder([row('obs_x264', 1), row('obs_nvenc_h264_tex', 0, false)], encoders)).toBe(null);
  });
});
