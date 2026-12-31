// Rooms, invitations, the lobby and who may do what. State lives in memory: a restarted server has no rooms,
// so nothing that was handed out before stays valid.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { accessToken } from './livekit.mjs';

const id = (n = 9) => randomBytes(n).toString('base64url');
export const same = (a, b) => {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
};

export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const KINDS = new Set(['browser', 'onframe', 'external']);
// Participants that are only a helper of someone else and are never listed or counted.
export const isHelper = (identity) => identity.startsWith('src-') || identity.startsWith('host');

const cleanName = (name) => {
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
  if (!s) throw new ApiError(400, 'name_required');
  return s;
};

export function createRooms(cfg, lk, now = () => Date.now()) {
  const rooms = new Map();

  const room = (roomId) => {
    const r = rooms.get(roomId);
    if (!r) throw new ApiError(404, 'no_such_room');
    return r;
  };
  const person = (r, pid) => {
    const p = r.people.get(pid);
    if (!p) throw new ApiError(404, 'no_such_participant');
    return p;
  };
  const seats = (r) => 1 + [...r.people.values()].filter((p) => p.status === 'approved').length; // the host has one
  const newInvite = (r) => {
    r.invite = { code: id(18), expires: now() + cfg.limits.inviteHours * 3600_000 };
  };
  const inviteUrl = (r) => `${cfg.publicUrl}/join#${r.invite.code}`;
  const sourceUrl = (r, pid) => `${cfg.localUrl ?? cfg.publicUrl}/source#r=${r.id}&p=${pid}&k=${r.sourceKey}`;

  const relayFor = (r, p) => {
    if (!cfg.relay.enabled || !p.relay) return null;
    const host = cfg.relay.publicHost;
    const ext = cfg.external?.active ? cfg.external : null;
    const { path, user, pass, readUser, readPass } = p.relay;
    return {
      srt: `srt://${host}:${cfg.relay.srtPort}?streamid=publish:${path}:${user}:${pass}&pkt_size=1316${ext ? `&passphrase=${cfg.secrets.srtPassphrase}` : ''}`,
      rtmp: ext ? '' : `rtmp://${host}:${cfg.relay.rtmpPort}/${path}?user=${user}&pass=${pass}`,
      whip: ext ? `${cfg.publicUrl}/${path}/whip` : `http://${host}:${cfg.relay.whipPort}/${path}/whip`,
      whipToken: `${user}:${pass}`,
      hostRead: `srt://${ext ? ext.lanIp : '127.0.0.1'}:${cfg.relay.srtPort}?streamid=read:${path}:${readUser}:${readPass}`,
    };
  };

  const view = (r, p) => ({
    id: p.id,
    name: p.name,
    kind: p.kind,
    status: p.status,
    joinedAt: p.joinedAt,
    sourceUrl: p.status === 'approved' ? sourceUrl(r, p.id) : undefined,
    relay: p.status === 'approved' && p.relay ? relayFor(r, p) : undefined,
  });

  const summary = (r) => ({
    id: r.id,
    name: r.name,
    maxParticipants: r.max,
    inviteUrl: inviteUrl(r),
    inviteExpires: r.invite.expires,
    participants: [...r.people.values()].filter((p) => p.status !== 'gone').map((p) => view(r, p)),
  });

  const hostCredentials = (r) => ({
    url: cfg.livekit.hostWsUrl ?? cfg.livekit.publicWsUrl,
    identity: 'host',
    token: accessToken(cfg, {
      identity: 'host',
      name: r.hostName,
      grant: { room: r.id, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true },
      metadata: { role: 'host' },
    }),
  });

  return {
    rooms,
    list: () => [...rooms.values()].map(summary),
    get: (roomId) => summary(room(roomId)),

    async create({ name, hostName, maxParticipants } = {}) {
      if (rooms.size >= cfg.limits.maxRooms) throw new ApiError(409, 'too_many_rooms');
      const max = maxParticipants === undefined ? cfg.limits.defaultParticipants : Number(maxParticipants);
      if (!Number.isInteger(max) || max < 2 || max > cfg.limits.maxParticipants) throw new ApiError(400, 'bad_max_participants');
      const r = { id: `room-${id()}`, name: cleanName(name || '합동 방송'), hostName: cleanName(hostName || '방장'), max, people: new Map(), sourceKey: id(24) };
      newInvite(r);
      // Seats are counted here; the SFU also holds hidden source subscribers, so it gets a generous ceiling.
      await lk.createRoom(r.id, max * 3 + 2);
      rooms.set(r.id, r);
      return { ...summary(r), host: hostCredentials(r) };
    },

    hostToken: (roomId) => hostCredentials(room(roomId)),

    renewInvite(roomId) {
      const r = room(roomId);
      newInvite(r);
      return summary(r);
    },

    async close(roomId) {
      const r = room(roomId);
      rooms.delete(r.id);
      await lk.deleteRoom(r.id).catch(() => undefined); // already empty or gone
    },

    /** A guest asks to come in with the code of the invite link. */
    join({ code, name, kind = 'browser' } = {}) {
      const r = [...rooms.values()].find((x) => same(x.invite.code, code));
      if (!r || r.invite.expires < now()) throw new ApiError(403, 'bad_invite');
      if (!KINDS.has(kind)) throw new ApiError(400, 'bad_kind');
      if ([...r.people.values()].filter((p) => p.status === 'waiting').length >= cfg.limits.maxParticipants) throw new ApiError(429, 'lobby_full');
      const p = { id: `g-${id(6)}`, ticket: id(24), name: cleanName(name), kind, status: 'waiting', joinedAt: now() };
      r.people.set(p.id, p);
      return { roomId: r.id, participantId: p.id, ticket: p.ticket, roomName: r.name, status: p.status };
    },

    /** The guest's own view; only the holder of the ticket may ask. A token is made only while approved. */
    mine({ roomId, participantId, ticket } = {}) {
      const r = rooms.get(roomId);
      const p = r?.people.get(participantId);
      if (!r || !p) return { status: 'closed' };
      if (!same(p.ticket, ticket)) throw new ApiError(403, 'bad_ticket');
      if (p.status !== 'approved') return { status: p.status };
      return {
        status: p.status,
        roomName: r.name,
        seats: r.max,
        url: cfg.livekit.publicWsUrl,
        identity: p.id,
        token: accessToken(cfg, {
          identity: p.id,
          name: p.name,
          grant: { room: r.id, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true },
          metadata: { role: 'guest', kind: p.kind },
        }),
        relay: p.relay ? relayFor(r, p) : undefined,
        relayOff: !cfg.relay.enabled,
      };
    },

    /** An approved guest (or the host for them) asks for addresses an external program can send to. */
    enableRelay(roomId, pid) {
      if (!cfg.relay.enabled) throw new ApiError(409, 'relay_disabled');
      const r = room(roomId);
      const p = person(r, pid);
      if (p.status !== 'approved') throw new ApiError(409, 'not_approved');
      p.relay ??= { path: `guest/${p.id}`, user: `u${id(6)}`, pass: id(18), readUser: `r${id(6)}`, readPass: id(18) };
      return view(r, p);
    },

    approve(roomId, pid) {
      const r = room(roomId);
      const p = person(r, pid);
      if (p.status === 'approved') return view(r, p);
      if (p.status !== 'waiting') throw new ApiError(409, 'not_waiting');
      if (seats(r) >= r.max) throw new ApiError(409, 'room_full');
      p.status = 'approved';
      return view(r, p);
    },

    /** Reject, remove (kick) or the guest leaving: the ticket, source page and relay path all stop working. */
    async remove(roomId, pid, status) {
      const r = room(roomId);
      const p = person(r, pid);
      const wasIn = p.status === 'approved';
      p.status = status;
      p.relay = undefined;
      if (wasIn) await lk.removeParticipant(r.id, p.id).catch(() => undefined);
    },

    leave({ roomId, participantId, ticket } = {}) {
      const p = rooms.get(roomId)?.people.get(participantId);
      if (!p) return Promise.resolve();
      if (!same(p.ticket, ticket)) throw new ApiError(403, 'bad_ticket');
      return this.remove(roomId, participantId, 'gone');
    },

    /** The page a browser source shows: it may only watch one approved guest. */
    source({ roomId, participantId, key } = {}) {
      const r = rooms.get(roomId);
      if (!r || !same(r.sourceKey, key)) throw new ApiError(403, 'bad_source_key');
      const p = r.people.get(participantId);
      if (!p || p.status !== 'approved') return { status: p?.status ?? 'gone' };
      return {
        status: 'approved',
        url: cfg.livekit.hostWsUrl ?? cfg.livekit.publicWsUrl,
        watch: p.id,
        name: p.name,
        token: accessToken(cfg, {
          identity: `src-${p.id}-${id(4)}`,
          grant: { room: r.id, roomJoin: true, canPublish: false, canPublishData: false, canSubscribe: true, hidden: true },
        }),
      };
    },

    /** MediaMTX asks whether a connection may publish or read. */
    relayAllowed({ action, path, user, password }) {
      for (const r of rooms.values()) {
        for (const p of r.people.values()) {
          if (p.status !== 'approved' || !p.relay || p.relay.path !== path) continue;
          if (action === 'publish') return same(p.relay.user, user) && same(p.relay.pass, password);
          if (action === 'read') return same(p.relay.readUser, user) && same(p.relay.readPass, password);
          return false;
        }
      }
      return false;
    },
  };
}
