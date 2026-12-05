import { describe, expect, it } from 'vitest';
import type { OutputInfo } from '../protocol/types';
import { activeOutputCount, initialState, mergeOutput, reducer, replaceOutputs } from './store';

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
