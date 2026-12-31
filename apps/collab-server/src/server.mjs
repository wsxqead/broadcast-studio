// Co-broadcast server: the HTTP API, the web pages and the relay's permission check.
// Run: node src/server.mjs --data <folder> [--port N] [--bind IP]   (stop: Ctrl+C or POST /api/admin/stop)
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, useLocal } from './config.mjs';
import { checkTurnPorts, externalStatus, startExternal } from './external.mjs';
import { roomService } from './livekit.mjs';
import { createRooms, ApiError, same, isHelper } from './rooms.mjs';
import { startServices } from './services.mjs';

const WEB = resolve(fileURLToPath(import.meta.url), '../../../collab-web/dist');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

const loopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

async function body(req) {
  let size = 0;
  const parts = [];
  for await (const c of req) {
    size += c.length;
    if (size > 16 * 1024) throw new ApiError(413, 'too_large');
    parts.push(c);
  }
  if (!parts.length) return {};
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8')) ?? {};
  } catch {
    throw new ApiError(400, 'bad_json');
  }
}

/** Sliding one-minute limit per address, for the calls a stranger can make. */
function limiter(max) {
  const seen = new Map();
  return (key) => {
    const t = Date.now();
    const list = (seen.get(key) ?? []).filter((x) => t - x < 60_000);
    if (list.length >= max) throw new ApiError(429, 'too_many_requests');
    list.push(t);
    seen.set(key, list);
    if (seen.size > 5000) seen.clear();
  };
}

export function createApp(cfg, lk = roomService(cfg), stop = () => undefined, ready = () => true, door = () => undefined) {
  const rooms = createRooms(cfg, lk);
  const joinLimit = limiter(30);

  const relayState = async () => {
    if (!cfg.relay.enabled) return new Map();
    try {
      const res = await fetch(`http://127.0.0.1:${cfg.relay.apiPort}/v3/paths/list?itemsPerPage=200`, {
        headers: { authorization: `Basic ${Buffer.from(`server:${cfg.secrets.relayApiPass}`).toString('base64')}` },
        signal: AbortSignal.timeout(2000),
      });
      return new Map((await res.json()).items.map((i) => [i.name, i]));
    } catch {
      return new Map();
    }
  };

  /** The room as the host sees it, with what the SFU and the relay actually receive right now. */
  const live = async (roomId) => {
    const r = rooms.get(roomId);
    const [people, paths] = await Promise.all([lk.listParticipants(roomId).catch(() => []), relayState()]);
    const byIdentity = new Map(people.filter((p) => !isHelper(p.identity)).map((p) => [p.identity, p]));
    for (const p of r.participants) {
      const s = byIdentity.get(p.id);
      p.connected = !!s;
      p.tracks = (s?.tracks ?? []).map((t) => ({ source: t.source, muted: !!t.muted, width: t.width, height: t.height }));
      if (p.relay) {
        const path = paths.get(`guest/${p.id}`);
        p.external = { receiving: !!path?.ready, bytes: path?.bytesReceived ?? 0, protocol: path?.source?.type ?? '' };
      }
    }
    r.hostConnected = people.some((p) => p.identity === 'host');
    r.relayAvailable = cfg.relay.enabled;
    return r;
  };

  const isHost = (req) => same(req.headers.authorization, `Bearer ${cfg.secrets.hostKey}`);
  const guestOf = (req, roomId, participantId) => ({ roomId, participantId, ticket: req.headers['x-ticket'] });

  async function api(req, url) {
    const m = req.method;
    const p = url.pathname.split('/').filter(Boolean).slice(1);
    // Through the external door only a guest's calls exist: nothing of the host's, whatever key is sent.
    if (req.external && !['health', 'join', 'me'].includes(p[0])) throw new ApiError(404, 'not_found');
    if (req.external && p[0] === 'health') return { ok: true };
    if (p[0] === 'health') return { ok: true, relay: cfg.relay.enabled, defaultParticipants: cfg.limits.defaultParticipants, maxParticipants: cfg.limits.maxParticipants };
    if (p[0] === 'join') {
      joinLimit(req.socket.remoteAddress);
      if (m === 'POST' && p.length === 1) return rooms.join(await body(req));
    }
    if (p[0] === 'me' && p.length >= 3) {
      const who = guestOf(req, p[1], p[2]);
      if (m === 'GET' && p.length === 3) return rooms.mine(who);
      if (m === 'DELETE' && p.length === 3) return rooms.leave(who);
      if (m === 'POST' && p[3] === 'relay') {
        if (rooms.mine(who).status !== 'approved') throw new ApiError(409, 'not_approved');
        rooms.enableRelay(p[1], p[2]);
        return rooms.mine(who);
      }
    }
    if (p[0] === 'source' && m === 'POST') return rooms.source(await body(req));

    // Everything below is the host's.
    if (!isHost(req)) throw new ApiError(401, 'host_key_required');
    if (p[0] === 'status' && m === 'GET') return { external: await externalStatus(cfg, door()), relay: cfg.relay.enabled };
    if (p[0] === 'admin' && p[1] === 'stop' && m === 'POST') {
      setTimeout(stop, 100);
      return {};
    }
    if (p[0] !== 'rooms') throw new ApiError(404, 'not_found');
    const [, roomId, kind, pid, action] = p;
    if (!roomId) return m === 'POST' ? rooms.create(await body(req)) : { rooms: rooms.list() };
    if (!kind) {
      if (m === 'GET') return live(roomId);
      if (m === 'DELETE') return rooms.close(roomId);
    }
    if (kind === 'token' && m === 'POST') return rooms.hostToken(roomId);
    if (kind === 'invite' && m === 'POST') return rooms.renewInvite(roomId);
    if (kind === 'participants' && pid && m === 'POST') {
      if (action === 'approve') return rooms.approve(roomId, pid);
      if (action === 'reject') return rooms.remove(roomId, pid, 'rejected');
      if (action === 'kick') return rooms.remove(roomId, pid, 'kicked');
      if (action === 'relay') return rooms.enableRelay(roomId, pid);
    }
    throw new ApiError(404, 'not_found');
  }

  function page(url, res) {
    const route = url.pathname === '/' || url.pathname === '/join' || url.pathname === '/source' ? '/index.html' : url.pathname;
    const file = normalize(join(WEB, route));
    if (!file.startsWith(WEB + sep) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': file.endsWith('.html') ? 'no-store' : 'max-age=3600',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    });
    createReadStream(file).pipe(res);
  }

  const handle = async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const send = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(value ?? {}));
    };
    try {
      if (url.pathname === '/internal/mtx-auth') {
        if (req.external || !loopback(req)) return send(404, {});
        const q = await body(req);
        // The relay asks about its own status API too: only this server, with its password, may use it.
        const allowed = q.action === 'api' ? q.user === 'server' && same(q.password, cfg.secrets.relayApiPass) : rooms.relayAllowed(q);
        return send(allowed ? 200 : 401, {});
      }
      // Nobody is let in before LiveKit (and the relay) answer: a room made earlier could not be used.
      if (url.pathname.startsWith('/api/')) return ready() ? send(200, await api(req, url)) : send(503, { error: 'starting' });
      if (req.method !== 'GET') return send(405, {});
      page(url, res);
    } catch (e) {
      if (!(e instanceof ApiError)) console.error(`request failed: ${req.method} ${url.pathname}: ${e.message}`);
      send(e instanceof ApiError ? e.status : 500, { error: e instanceof ApiError ? e.code : 'server_error' });
    }
  };
  const server = createServer(handle);
  const external = (req, res) => {
    req.external = true;
    return handle(req, res);
  };
  return { server, rooms, external };
}

export async function startServer(cfg) {
  let services;
  let server;
  let door;
  const stop = () => {
    door?.stop();
    server?.close();
    server?.closeAllConnections();
    services?.stop();
    rmSync(join(cfg.data, 'server.pid'), { force: true });
  };
  const app = createApp(cfg, roomService(cfg), stop, () => !!services, () => door);
  server = app.server;
  await new Promise((r, j) => server.once('error', j).listen(cfg.port, cfg.bind, r));
  if (cfg.external.active) {
    try {
      door = await startExternal(cfg, app.external);
    } catch (e) {
      // The room still works on this computer; the host is told why outsiders cannot come.
      console.error(`external access off: ${e.message}`);
      cfg.external.active = false;
      cfg.external.problems = [e.code === 'EADDRINUSE' ? 'port_in_use' : 'listen_failed'];
      useLocal(cfg);
    }
  }
  await checkTurnPorts(cfg);
  try {
    services = await startServices(cfg, (name, code) => console.error(`${name} stopped unexpectedly (${code})`));
  } catch (e) {
    door?.stop();
    server.close();
    throw e;
  }
  writeFileSync(join(cfg.data, 'server.pid'), String(process.pid));
  return { ...app, stop, services, door };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (name) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const overrides = {};
  if (arg('port')) overrides.port = Number(arg('port'));
  if (arg('bind')) overrides.bind = arg('bind');
  const cfg = loadConfig(arg('data') ?? join(process.env.LOCALAPPDATA ?? '.', 'OnframeCollabServer'), overrides);
  const app = await startServer(cfg);
  console.log(`collab server ${cfg.publicUrl}  (LiveKit ${cfg.livekit.publicWsUrl}, relay ${cfg.relay.enabled ? 'on' : 'off'})`);
  console.log(`data folder: ${cfg.data}  (host key: hostKey in secrets.json)`);
  for (const s of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(s, () => { app.stop(); process.exit(0); });
}
