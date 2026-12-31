// LiveKit access tokens (HS256 JWT) and the few RoomService calls we need (Twirp over HTTP).
import { createHmac } from 'node:crypto';

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

export function accessToken(cfg, { identity, name, grant, metadata, seconds }) {
  const now = Math.floor(Date.now() / 1000);
  const body = {
    iss: cfg.secrets.apiKey,
    sub: identity ?? '',
    name,
    metadata: metadata ? JSON.stringify(metadata) : undefined,
    nbf: now - 10,
    exp: now + (seconds ?? cfg.limits.tokenSeconds),
    video: grant,
  };
  const head = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(body)}`;
  return `${head}.${createHmac('sha256', cfg.secrets.apiSecret).update(head).digest('base64url')}`;
}

export function roomService(cfg) {
  const call = async (method, payload, room) => {
    const jwt = accessToken(cfg, { identity: 'collab-server', grant: { roomAdmin: true, roomCreate: true, roomList: true, room }, seconds: 60 });
    const res = await fetch(`${cfg.livekit.url}/twirp/livekit.RoomService/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${jwt}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`livekit ${method}: ${res.status}`);
    return res.json();
  };
  return {
    createRoom: (room, maxParticipants) => call('CreateRoom', { name: room, empty_timeout: 3600, departure_timeout: 60, max_participants: maxParticipants }, room),
    deleteRoom: (room) => call('DeleteRoom', { room }, room),
    listParticipants: async (room) => (await call('ListParticipants', { room }, room)).participants ?? [],
    removeParticipant: (room, identity) => call('RemoveParticipant', { room, identity }, room),
    listRooms: async () => (await call('ListRooms', {})).rooms ?? [],
  };
}
