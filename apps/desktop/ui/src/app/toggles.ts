// Shortcut actions that need the current state first: show/hide a source, turn a filter on or off.

import type { Bridge } from '../protocol/bridge';
import type { Command } from '../protocol/types';

type Run = (cmd: Command, params?: Record<string, unknown>) => Promise<unknown>;

/** Shortcut argument of a filter: the source id and the filter name (names may contain anything). */
export const filterArg = (sourceId: string, name: string): string => `${sourceId}\n${name}`;

/** Every place of the source in the scene being edited is shown or hidden together. */
export async function toggleSource(bridge: Bridge, run: Run, sourceId: string): Promise<void> {
  const list = await bridge.request<{ sceneId: string; items: { itemId: number; sourceId: string; visible: boolean }[] }>('source.list', {});
  const items = list.items.filter((i) => i.sourceId === sourceId);
  if (!items.length) return;
  const visible = !items[0].visible;
  await Promise.all(items.map((i) => run('source.setVisible', { sceneId: list.sceneId, itemId: i.itemId, visible })));
}

export async function toggleFilter(bridge: Bridge, run: Run, arg: string): Promise<void> {
  const cut = arg.indexOf('\n');
  if (cut < 0) return;
  const sourceId = arg.slice(0, cut);
  const name = arg.slice(cut + 1);
  const list = await bridge.request<{ filters: { name: string; enabled: boolean }[] }>('filter.list', { sourceId });
  const filter = list.filters.find((f) => f.name === name);
  if (filter) await run('filter.update', { sourceId, name, enabled: !filter.enabled });
}
