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

// Phase 9.0: the per-command parameter contract in protocol.json.
type Contract = { params: Record<string, string>; result: string };
const contracts = (spec as unknown as { contracts: Record<string, Contract> }).contracts;

describe('parameter contracts', () => {
  it('has a contract for every command and no extras', () => {
    expect(Object.keys(contracts).sort()).toEqual([...spec.commands].sort());
  });

  it('uses only known parameter types', () => {
    const ok = /^(string|int|number|bool|object|array|rects)\??$/;
    for (const [cmd, c] of Object.entries(contracts)) {
      expect(typeof c.result, cmd).toBe('string');
      for (const [name, type] of Object.entries(c.params)) expect(type, `${cmd}.${name}`).toMatch(ok);
    }
  });

  it('matches every literal call site in the UI sources', () => {
    // Sources are read as text through Vite (no Node typings needed); tests and diagnostics are skipped.
    const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.ts'], { query: '?raw', import: 'default', eager: true });
    const files = Object.keys(sources);
    // request('cmd', { a: 1, b }) / run('cmd', { ... }) with a flat object literal.
    const call = /\b(?:request|run)(?:<[^>()]*>)?\(\s*'([a-z]+\.[A-Za-z]+)'\s*,\s*\{([^{}]*)\}/g;
    let checked = 0;
    const problems: string[] = [];
    for (const f of files) {
      const text = sources[f];
      for (const m of text.matchAll(call)) {
        const c = contracts[m[1]];
        if (!c) continue;
        const body = m[2];
        if (body.includes('...')) continue; // spread: keys unknown statically
        const keys = [...body.matchAll(/(?:^|,)\s*([A-Za-z_]\w*)\s*(?::|(?=,|$))/g)].map((k) => k[1]);
        checked++;
        for (const k of keys) if (!(k in c.params)) problems.push(`${f}: ${m[1]} sends unknown param '${k}'`);
        for (const [k, t] of Object.entries(c.params)) if (!t.endsWith('?') && !keys.includes(k)) problems.push(`${f}: ${m[1]} misses required param '${k}'`);
      }
    }
    expect(checked).toBeGreaterThan(20);
    expect(problems).toEqual([]);
  });
});
