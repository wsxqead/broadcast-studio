import { describe, expect, it } from 'vitest';
import { dbToFraction } from '../components/ui/Meter';
import { channelMonogram, formatDb, formatDuration, formatKbps } from './format';

describe('format', () => {
  it('formats durations and rates', () => {
    expect(formatDuration(3725)).toBe('01:02:05');
    expect(formatKbps(6170)).toBe('6.17 Mbps');
    expect(formatKbps(800)).toBe('800 kbps');
    expect(formatDb(-96)).toBe('-∞ dB');
  });
  it('maps dB to meter fraction', () => {
    expect(dbToFraction(-96)).toBe(0);
    expect(dbToFraction(0)).toBe(1);
    expect(dbToFraction(-30)).toBeCloseTo(0.5);
  });
});

describe('channelMonogram', () => {
  it('uses the initials of two words, or two letters of one', () => {
    expect(channelMonogram('Local A')).toBe('LA');
    expect(channelMonogram('my stream')).toBe('MS');
    expect(channelMonogram('치지직')).toBe('치지');
    expect(channelMonogram('Twitch')).toBe('TW');
    expect(channelMonogram('  ')).toBe('?');
  });
});
