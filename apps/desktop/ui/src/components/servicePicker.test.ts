import { describe, expect, it } from 'vitest';
import { withinService } from './ServicePicker';

const AUDIO = [96, 128, 160, 192, 256, 320];

describe('service limits', () => {
  it('lowers bitrates to the maximum and takes the key frame interval', () => {
    expect(withinService({ videoKbps: 8000, keyintSec: 4, audioKbps: 320 }, { maxVideoKbps: 6000, maxAudioKbps: 160, keyintSec: 2 }, AUDIO)).toEqual({
      videoKbps: 6000,
      keyintSec: 2,
      audioKbps: 160,
    });
  });
  it('never raises a value and keeps what the service does not name', () => {
    expect(withinService({ videoKbps: 2500, keyintSec: 1, audioKbps: 96 }, { maxVideoKbps: 51000, maxAudioKbps: 0, keyintSec: 0 }, AUDIO)).toEqual({
      videoKbps: 2500,
      keyintSec: 1,
      audioKbps: 96,
    });
  });
});
