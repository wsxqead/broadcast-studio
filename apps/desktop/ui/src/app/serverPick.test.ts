import { describe, expect, it } from 'vitest';
import { pickServer, toMeasure, type ServerTrial } from './serverPick';

const server = (name: string, ms: number) => ({ name, url: `rtmp://${name}/app`, ms });
const trial = (name: string, ms: number, verdict: 'ok' | 'limited' | null, measuredKbps = 0): ServerTrial => ({
  server: server(name, ms),
  result: verdict ? { ok: true, targetKbps: 6000, verdict, measuredKbps } : { ok: false, targetKbps: 6000, error: 'connect' },
});

describe('server choice', () => {
  it('measures the three quickest that answered', () => {
    expect(toMeasure([server('a', 90), server('dead', -1), server('b', 10), server('c', 50), server('d', 70)]).map((s) => s.name)).toEqual(['b', 'c', 'd']);
    expect(toMeasure([server('dead', -1)])).toEqual([]);
  });
  it('takes the quickest server that carried the bitrate', () => {
    expect(pickServer([trial('a', 5, 'limited', 5000), trial('b', 40, 'ok', 6000), trial('c', 20, 'ok', 6000)])?.server.name).toBe('c');
  });
  it('else the one that took the most', () => {
    expect(pickServer([trial('a', 5, 'limited', 2000), trial('b', 40, 'limited', 3500)])?.server.name).toBe('b');
  });
  it('chooses nothing without a measurement', () => {
    expect(pickServer([trial('a', 5, null)])).toBeNull();
    expect(pickServer([])).toBeNull();
  });
});
