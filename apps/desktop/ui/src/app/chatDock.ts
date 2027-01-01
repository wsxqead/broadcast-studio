import type { DockInfo } from '../protocol/types';

/**
 * YouTube's chat page of one live broadcast (the address OBS uses for its chat dock). The other linked platforms
 * document no chat page address, so none is made up for them.
 */
export const youtubeChatUrl = (broadcastId: string) => `https://www.youtube.com/live_chat?is_popout=1&v=${encodeURIComponent(broadcastId)}`;

/** The chat dock made earlier for any broadcast: it is pointed at the new one instead of adding another. */
export const findYoutubeChatDock = (docks: readonly DockInfo[]) => docks.find((d) => d.url.startsWith('https://www.youtube.com/live_chat?'));
