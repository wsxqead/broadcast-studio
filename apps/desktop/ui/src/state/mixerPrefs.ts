// How the mixer shows its channels (own names, hidden ones, upright faders).
// Program settings, read once; kept outside the reducer like the levels.

import { useEffect, useSyncExternalStore } from 'react';
import type { Bridge } from '../protocol/bridge';
import type { AppSettings } from '../protocol/types';
import { setMeterDecay } from './levels';

export interface MixerPrefs {
  vertical: boolean;
  channels: NonNullable<AppSettings['mixerChannels']>;
}

let prefs: MixerPrefs = { vertical: false, channels: [] };
let loadedFor: Bridge | null = null;
const listeners = new Set<() => void>();
const publish = (next: MixerPrefs) => {
  prefs = next;
  listeners.forEach((l) => l());
};
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

export function applyMixerSettings(s: AppSettings): void {
  setMeterDecay(s.meterDecay ?? 'fast');
  publish({ vertical: !!s.mixerVertical, channels: s.mixerChannels ?? [] });
}

export const channelPref = (p: MixerPrefs, id: string): { name?: string; hidden?: boolean } => p.channels.find((c) => c.id === id) ?? {};

// Another window (a panel of its own) may have changed the list: apply the change to the saved one.
function save(bridge: Bridge, change: (channels: MixerPrefs['channels']) => MixerPrefs['channels']): void {
  publish({ ...prefs, channels: change(prefs.channels) });
  void bridge
    .request<AppSettings>('settings.get')
    .then((s) => {
      const channels = change(s.mixerChannels ?? []);
      applyMixerSettings({ ...s, mixerChannels: channels });
      return bridge.request('settings.set', { mixerChannels: channels });
    })
    .catch(() => undefined);
}

export function setChannelPref(bridge: Bridge, id: string, patch: { name?: string; hidden?: boolean }): void {
  save(bridge, (channels) => {
    const row = { ...channelPref({ vertical: false, channels }, id), ...patch, id };
    const rest = channels.filter((c) => c.id !== id);
    return row.name || row.hidden ? [...rest, row] : rest;
  });
}

export function showAllChannels(bridge: Bridge): void {
  save(bridge, (channels) => channels.filter((c) => c.name).map((c) => ({ ...c, hidden: false })));
}

/** Pass the bridge from the component that should load the settings. */
export function useMixerPrefs(bridge?: Bridge): MixerPrefs {
  useEffect(() => {
    if (!bridge) return undefined;
    const load = () => {
      bridge
        .request<AppSettings>('settings.get')
        .then(applyMixerSettings)
        .catch(() => {
          loadedFor = null;
        });
    };
    if (loadedFor !== bridge) {
      loadedFor = bridge;
      load();
    }
    window.addEventListener('focus', load); // another window may have changed them
    return () => window.removeEventListener('focus', load);
  }, [bridge]);
  return useSyncExternalStore(subscribe, () => prefs);
}
