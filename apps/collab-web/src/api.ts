export interface Relay {
  srt: string;
  rtmp: string;
  whip: string;
  whipToken: string;
}
export interface Mine {
  status: 'waiting' | 'approved' | 'rejected' | 'kicked' | 'gone' | 'closed';
  roomName?: string;
  seats?: number;
  url?: string;
  identity?: string;
  token?: string;
  relay?: Relay;
  relayOff?: boolean;
}
export interface Seat {
  roomId: string;
  participantId: string;
  ticket: string;
  roomName: string;
}

export class ApiError extends Error {}

export async function api<T>(method: string, path: string, body?: unknown, ticket?: string): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { ...(ticket ? { 'x-ticket': ticket } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const value = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new ApiError(value.error ?? `http_${res.status}`);
  return value;
}
