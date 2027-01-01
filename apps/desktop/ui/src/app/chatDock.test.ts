import { describe, expect, it } from 'vitest';
import type { DockInfo } from '../protocol/types';
import { findYoutubeChatDock, youtubeChatUrl } from './chatDock';

describe('YouTube chat dock', () => {
  it('addresses one broadcast', () => {
    expect(youtubeChatUrl('ab_1-x')).toBe('https://www.youtube.com/live_chat?is_popout=1&v=ab_1-x');
    expect(youtubeChatUrl('a&b=c')).toBe('https://www.youtube.com/live_chat?is_popout=1&v=a%26b%3Dc');
  });
  it('finds the dock made earlier and no other', () => {
    const dock = (url: string) => ({ id: url, url }) as DockInfo;
    const mine = dock(youtubeChatUrl('x'));
    expect(findYoutubeChatDock([dock('https://example.com/live_chat?v=x'), mine])).toBe(mine);
    expect(findYoutubeChatDock([dock('https://www.youtube.com/watch?v=x')])).toBeUndefined();
  });
});
