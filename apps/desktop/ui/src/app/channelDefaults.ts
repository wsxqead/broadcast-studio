import type { ChannelDefaults } from '../components/SetupWizard';

/**
 * What the setup wizard suggests for new channels. The encoder and bitrate stay (localStorage); the platform
 * is offered once, right after the wizard, and is never stored: every later "add channel" shows the list.
 */
export const CHANNEL_DEFAULTS_KEY = 'ui.channelDefaults';

/** Reads a stored value. Versions before this one also stored `platformId`; it is ignored. */
export function parseChannelDefaults(text: string | null): ChannelDefaults | null {
  try {
    const value = JSON.parse(text ?? 'null') as ChannelDefaults | null;
    if (!value || typeof value !== 'object') return null;
    const kept: ChannelDefaults = { ...value };
    delete kept.platformId;
    return kept;
  } catch {
    return null;
  }
}

/** A channel name that no existing channel has: "YouTube", "YouTube 2", "YouTube 3"… */
export function freeChannelName(base: string, taken: readonly string[]): string {
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n += 1) {
    if (!taken.includes(`${base} ${n}`)) return `${base} ${n}`;
  }
}
