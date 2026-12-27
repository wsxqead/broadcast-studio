import { describe, expect, it } from 'vitest';
import type { OutputInfo } from '../protocol/types';
import { activeOutputCount, broadcastSummary, initialState, mergeOutput, reducer, replaceOutputs } from './store';

const out = (over: Partial<OutputInfo>): OutputInfo => ({
  id: 'A',
  name: 'Local A',
  kind: 'rtmp',
  session: 1,
  state: 'Idle',
  stateElapsedS: 0,
  uptimeS: 0,
  bytesTotal: 0,
  kbps: 0,
  frames: 0,
  droppedFrames: 0,
  congestion: 0,
  reconnects: 0,
  lastStopMs: 0,
  lastError: '',
  reconnectAttempt: 0,
  retryMax: 0,
  stopCode: 0,
  errorKind: '',
  videoEncoder: '',
  videoShared: false,
  audioShared: false,
  ...over,
});

describe('output generation policy', () => {
  it('ignores an update from an older session', () => {
    const current = out({ session: 3, state: 'Streaming' });
    expect(mergeOutput(current, out({ session: 2, state: 'Idle' }))).toBe(current);
  });
  it('accepts the same or a newer session', () => {
    expect(mergeOutput(out({ session: 3 }), out({ session: 3, state: 'Stopping' })).state).toBe('Stopping');
    expect(mergeOutput(out({ session: 3 }), out({ session: 4, state: 'Starting' })).session).toBe(4);
  });
});

describe('reducer', () => {
  it('shows a state only after the engine event (not after the request)', () => {
    let s = reducer(initialState, { type: 'event', event: 'output.stateChanged', data: out({ state: 'Connecting' }) });
    expect(s.outputs.A.state).toBe('Connecting');
    s = reducer(s, { type: 'event', event: 'output.stateChanged', data: out({ state: 'Streaming' }) });
    expect(activeOutputCount(s)).toBe(1);
  });
  it('keeps a stopping output active until the engine reports Idle', () => {
    let s = reducer(initialState, { type: 'event', event: 'output.stateChanged', data: out({ state: 'Stopping', stateElapsedS: 12 }) });
    expect(s.outputs.A.stateElapsedS).toBe(12);
    s = reducer(s, { type: 'event', event: 'output.stateChanged', data: out({ state: 'Idle' }) });
    expect(activeOutputCount(s)).toBe(0);
  });
  it('updates a source only in the scene it belongs to', () => {
    const base = reducer(initialState, {
      type: 'sources',
      sources: { sceneId: 'pattern', items: [{ itemId: 1, name: 'x', type: 't', typeName: 'T', visible: true, hasAudio: false, sourceId: 's', locked: false, isScene: false, uses: 1, width: 0, height: 0 }] },
    });
    const other = reducer(base, { type: 'event', event: 'source.changed', data: { sceneId: 'solid', itemId: 1, name: 'x', type: 't', typeName: 'T', visible: false, hasAudio: false, sourceId: 's', locked: false, isScene: false, uses: 1, width: 0, height: 0 } });
    expect(other.sources?.items[0].visible).toBe(true);
    const same = reducer(base, { type: 'event', event: 'source.changed', data: { sceneId: 'pattern', itemId: 1, name: 'x', type: 't', typeName: 'T', visible: false, hasAudio: false, sourceId: 's', locked: false, isScene: false, uses: 1, width: 0, height: 0 } });
    expect(same.sources?.items[0].visible).toBe(false);
  });
});

describe('full output lists (Phase 5.1)', () => {
  it('drops outputs removed from the profile and takes a rebuilt output (lower session)', () => {
    const s0 = { ...initialState, outputs: { A: out({ id: 'A', session: 5 }), B: out({ id: 'B', session: 2 }) }, outputOrder: ['A', 'B'] };
    const r = replaceOutputs(s0, [out({ id: 'A', session: 0, name: 'renamed' })]);
    expect(r.outputOrder).toEqual(['A']);
    expect(r.outputs.A.name).toBe('renamed');
    expect(r.outputs.B).toBeUndefined();
  });
});

describe('studio mode state (Phase 6.1)', () => {
  const studio = { enabled: true, previewSceneId: 'b', programSceneId: 'a', swap: true, tbar: -1, duplicate: false, duplicateSources: false, vertical: false, live: false, sharedCount: 1, shared: [{ name: 'x' }] };
  const scenes = [
    { id: 'a', name: 'A' },
    { id: 'b', name: 'B' },
  ];
  const sources = { sceneId: 'b', items: [] };

  it('takes the studio state from scene.changed (the host is the truth)', () => {
    const s = reducer(initialState, {
      type: 'event',
      event: 'scene.changed',
      data: { scenes, currentSceneId: 'a', transitioning: false, pendingSceneId: '', studio, sources },
    });
    expect(s.scenes?.studio).toEqual(studio);
    expect(s.scenes?.currentSceneId).toBe('a');
    expect(s.sources?.sceneId).toBe('b'); // the edit scene is Preview
  });

  it('keeps no studio state when the host sent none (mode off in an older host)', () => {
    const s = reducer(initialState, {
      type: 'event',
      event: 'scene.changed',
      data: { scenes, currentSceneId: 'a', sources: { sceneId: 'a', items: [] } },
    });
    expect(s.scenes?.studio).toBeUndefined();
  });
});

describe('broadcastSummary (top bar controls, Phase 12)', () => {
  const withOutputs = (list: OutputInfo[]) => reducer(initialState, { type: 'event', event: 'output.stats', data: { outputs: list } } as never);
  it('is empty without outputs', () => {
    const b = broadcastSummary(initialState);
    expect(b).toMatchObject({ total: 0, active: 0, streaming: 0, elapsedS: 0 });
  });
  it('counts each phase and takes the longest uptime of outputs on air', () => {
    const s = withOutputs([
      out({ id: 'A', state: 'Streaming', uptimeS: 120 }),
      out({ id: 'B', state: 'Reconnecting', uptimeS: 300 }),
      out({ id: 'C', state: 'Connecting', uptimeS: 0 }),
      out({ id: 'D', state: 'Stopping', uptimeS: 999 }),
      out({ id: 'E', state: 'Failed' }),
      out({ id: 'F', state: 'Idle' }),
    ]);
    const b = broadcastSummary(s);
    expect(b).toMatchObject({ total: 6, streaming: 1, reconnecting: 1, connecting: 1, stopping: 1, failed: 1, active: 3, elapsedS: 300 });
  });
  it('does not count a stopping output as something stop would end', () => {
    expect(broadcastSummary(withOutputs([out({ id: 'A', state: 'Stopping', uptimeS: 50 })])).active).toBe(0);
  });
});
