// Audio levels arrive ~20 times per second. They are kept outside the React
// reducer so only the meters re-render (useSyncExternalStore).

import { useSyncExternalStore } from 'react';
import type { AudioLevel } from '../protocol/types';

let levels: Record<string, AudioLevel> = {};
const listeners = new Set<() => void>();

// How fast a meter falls, dB per second (OBS' fast / medium / slow).
const DECAY_DB = { fast: 23.53, medium: 11.76, slow: 8.57 } as const;
let decay: number = DECAY_DB.fast;
let last = 0;

export function setMeterDecay(speed: keyof typeof DECAY_DB): void {
  decay = DECAY_DB[speed] ?? DECAY_DB.fast;
}

/** Rises at once, falls at the decay speed. */
export function fall(previous: number, next: number, seconds: number, rate: number): number {
  return Math.max(next, previous - rate * seconds);
}

export function setLevels(list: AudioLevel[], now: number = Date.now()): void {
  const seconds = Math.min(1, Math.max(0, (now - last) / 1000));
  last = now;
  const next: Record<string, AudioLevel> = {};
  for (const l of list) {
    const p = levels[l.id];
    next[l.id] = p
      ? {
          id: l.id,
          magnitudeL: fall(p.magnitudeL, l.magnitudeL, seconds, decay),
          magnitudeR: fall(p.magnitudeR, l.magnitudeR, seconds, decay),
          peakL: fall(p.peakL, l.peakL, seconds, decay),
          peakR: fall(p.peakR, l.peakR, seconds, decay),
        }
      : l;
  }
  levels = next;
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

const silent = (id: string): AudioLevel => ({ id, magnitudeL: -96, magnitudeR: -96, peakL: -96, peakR: -96 });

export function useLevel(id: string): AudioLevel {
  return useSyncExternalStore(subscribe, () => levels[id] ?? silentCache(id));
}

const cache = new Map<string, AudioLevel>();
function silentCache(id: string): AudioLevel {
  let v = cache.get(id);
  if (!v) {
    v = silent(id);
    cache.set(id, v);
  }
  return v;
}
