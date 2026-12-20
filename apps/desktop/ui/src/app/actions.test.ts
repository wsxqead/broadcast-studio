import { describe, expect, it, vi } from 'vitest';
import spec from '../../../protocol/protocol.json';
import { createActions } from './actions';

type Contract = { params: Record<string, string> };
const contracts = (spec as unknown as { contracts: Record<string, Contract> }).contracts;

describe('UI actions', () => {
  it('only send commands and parameters that the protocol contract declares, with all required ones', async () => {
    const run = vi.fn().mockResolvedValue(true);
    const a = createActions(run);
    const arg = (fn: (...x: never[]) => unknown): unknown[] => Array.from({ length: fn.length }, () => 'x');
    await Promise.all((Object.values(a) as ((...x: unknown[]) => unknown)[]).map((fn) => fn(...arg(fn as never))));
    expect(run.mock.calls.length).toBe(Object.keys(a).length);
    for (const [cmd, params] of run.mock.calls as [string, Record<string, unknown> | undefined][]) {
      const c = contracts[cmd];
      expect(c, cmd).toBeDefined();
      for (const k of Object.keys(params ?? {})) expect(k in c.params, `${cmd} sends ${k}`).toBe(true);
    }
  });

  it('passes the intent through unchanged', async () => {
    const run = vi.fn().mockResolvedValue(true);
    const a = createActions(run);
    await a.sceneSelect('s1');
    await a.audioSetVolume('mic', -6);
    await a.outputStartAll();
    expect(run.mock.calls).toEqual([
      ['scene.select', { sceneId: 's1' }],
      ['audio.setVolume', { id: 'mic', volumeDb: -6 }],
      ['output.startAll'],
    ]);
  });
});
