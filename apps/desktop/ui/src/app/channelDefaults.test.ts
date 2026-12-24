import { describe, expect, it } from 'vitest';
import { freeChannelName, parseChannelDefaults } from './channelDefaults';

describe('parseChannelDefaults', () => {
  it('drops the platform an older version stored and keeps the recommendation', () => {
    expect(parseChannelDefaults('{"platformId":"twitch","encoder":"nvenc","bitrateKbps":4500}')).toEqual({ encoder: 'nvenc', bitrateKbps: 4500 });
  });
  it('returns null for nothing or damaged text', () => {
    expect(parseChannelDefaults(null)).toBeNull();
    expect(parseChannelDefaults('{')).toBeNull();
    expect(parseChannelDefaults('3')).toBeNull();
  });
});

describe('freeChannelName', () => {
  it('numbers further channels of the same platform', () => {
    expect(freeChannelName('YouTube', [])).toBe('YouTube');
    expect(freeChannelName('YouTube', ['YouTube'])).toBe('YouTube 2');
    expect(freeChannelName('YouTube', ['YouTube', 'YouTube 2'])).toBe('YouTube 3');
  });
});
