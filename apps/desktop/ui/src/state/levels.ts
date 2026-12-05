// Audio levels arrive ~20 times per second. They are kept outside the React
// reducer so only the meters re-render (useSyncExternalStore).

import { useSyncExternalStore } from 'react';
import type { AudioLevel } from '../protocol/types';

let levels: Record<string, AudioLevel> = {};
const listeners = new Set<() => void>();

export function setLevels(list: AudioLevel[]): void {
  const next: Record<string, AudioLevel> = {};
  for (const l of list) next[l.id] = l;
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
