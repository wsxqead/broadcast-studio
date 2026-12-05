import { describe, expect, it, vi } from 'vitest';
import spec from '../../../protocol/protocol.json';
import { Bridge, BridgeError } from './bridge';
import { COMMANDS, EVENTS, PROTOCOL_VERSION } from './types';

describe('protocol contract', () => {
  it('matches protocol.json (shared with the native host)', () => {
    expect(PROTOCOL_VERSION).toBe(spec.version);
    expect([...COMMANDS].sort()).toEqual([...spec.commands].sort());
    expect([...EVENTS].sort()).toEqual([...spec.events].sort());
  });
});

function fakeWebView() {
  const listeners: ((e: { data: unknown }) => void)[] = [];
  const sent: string[] = [];
  return {
    sent,
    deliver: (data: unknown) => listeners.forEach((l) => l({ data })),
    postMessage: (m: string) => sent.push(m),
    addEventListener: (_: 'message', l: (e: { data: unknown }) => void) => listeners.push(l),
    removeEventListener: () => {},
  };
}

describe('Bridge', () => {
  it('sends a versioned request and resolves with the result', async () => {
    const wv = fakeWebView();
    const b = new Bridge(wv);
    const p = b.request('diag.ping', { t: 1 });
    const req = JSON.parse(wv.sent[0]);
    expect(req).toMatchObject({ v: 1, type: 'req', cmd: 'diag.ping', params: { t: 1 } });
    wv.deliver({ v: 1, type: 'res', id: req.id, ok: true, result: { t: 1 } });
    await expect(p).resolves.toEqual({ t: 1 });
  });

  it('rejects with the native error code', async () => {
    const wv = fakeWebView();
    const b = new Bridge(wv);
    const p = b.request('output.start', { id: 'Z' });
    const req = JSON.parse(wv.sent[0]);
    wv.deliver({ v: 1, type: 'res', id: req.id, ok: false, error: { code: 'not_found', message: 'no such output' } });
    await expect(p).rejects.toMatchObject({ code: 'not_found' });
  });

  it('times out when the host does not answer', async () => {
    vi.useFakeTimers();
    const b = new Bridge(fakeWebView());
    const p = b.request('scene.list', {}, 100);
    vi.advanceTimersByTime(150);
    await expect(p).rejects.toBeInstanceOf(BridgeError);
    vi.useRealTimers();
  });

  it('refuses commands outside the contract', async () => {
    const b = new Bridge(fakeWebView());
    await expect(b.request('system.exec' as never)).rejects.toMatchObject({ code: 'unknown_command' });
  });

  it('drops duplicate or reordered events', () => {
    const wv = fakeWebView();
    const b = new Bridge(wv);
    const seen: number[] = [];
    b.on('engine.ready', (_d, seq) => seen.push(seq));
    wv.deliver({ v: 1, type: 'evt', event: 'engine.ready', seq: 5, data: {} });
    wv.deliver({ v: 1, type: 'evt', event: 'engine.ready', seq: 4, data: {} });
    wv.deliver({ v: 1, type: 'evt', event: 'engine.ready', seq: 6, data: {} });
    expect(seen).toEqual([5, 6]);
  });

  it('reports no host outside the desktop app', async () => {
    const b = new Bridge(null);
    expect(b.connected).toBe(false);
    await expect(b.request('engine.getState')).rejects.toMatchObject({ code: 'no_host' });
  });
});
