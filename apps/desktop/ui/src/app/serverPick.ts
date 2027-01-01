import type { BandwidthTestResult, IngestServer } from '../protocol/types';

/** How many of the quickest servers get an upload measurement (each takes about 11 s). */
export const TRIED_SERVERS = 3;

export interface ServerTrial {
  server: IngestServer;
  result: BandwidthTestResult;
}

/** The servers worth measuring: those that answered, quickest first. */
export function toMeasure(servers: readonly IngestServer[]): IngestServer[] {
  return servers.filter((s) => s.ms >= 0).sort((a, b) => a.ms - b.ms).slice(0, TRIED_SERVERS);
}

/**
 * The quickest server that carried the bitrate; when none did, the one that took the most. null when nothing was
 * measured: the choice then stays with the user.
 */
export function pickServer(trials: readonly ServerTrial[]): ServerTrial | null {
  const measured = trials.filter((t) => t.result.ok);
  const carried = measured.filter((t) => t.result.verdict === 'ok').sort((a, b) => a.server.ms - b.server.ms);
  if (carried.length) return carried[0];
  return [...measured].sort((a, b) => (b.result.measuredKbps ?? 0) - (a.result.measuredKbps ?? 0))[0] ?? null;
}
