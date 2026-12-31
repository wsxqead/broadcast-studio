// The door for participants outside this computer: one HTTPS port that serves the join page and the guest calls,
// and passes the call signalling (WSS) and WHIP on to the programs listening on this computer only.
// The host's own calls stay on the loopback HTTP server and are refused here.
import { X509Certificate } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:https';
import { connect as netConnect, createServer as createTcpServer } from 'node:net';
import { connect as tlsConnect, createSecureContext } from 'node:tls';
import { addressKind, isIPv4, listAddresses } from './network.mjs';

/** Reads the certificate and key; `problems` holds codes the program can word for the user. */
export function readCertificate({ host, cert, key }) {
  const problems = [];
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host ?? '')) return { problems: ['host'] };
  let pem;
  try {
    pem = { cert: readFileSync(cert), key: readFileSync(key) };
  } catch {
    return { problems: ['cert_unreadable'] };
  }
  let expires = '';
  try {
    createSecureContext(pem); // throws when the key does not belong to the certificate
    const leaf = new X509Certificate(pem.cert);
    expires = leaf.validTo;
    if (!(isIPv4(host) ? leaf.checkIP(host) : leaf.checkHost(host))) problems.push('cert_host');
    if (Date.parse(leaf.validTo) < Date.now()) problems.push('cert_expired');
    if (Date.parse(leaf.validFrom) > Date.now()) problems.push('cert_not_yet');
  } catch {
    problems.push('cert_invalid');
  }
  return { pem, expires, problems };
}

const SIGNAL = /^\/rtc(\/|$)/;
const WHIP = /^\/guest\/g-[A-Za-z0-9_-]+\/whip(\/[A-Za-z0-9_-]+)?$/;

/** Where a request on the external port goes: 'signal', 'whip' or '' (the server's own pages and calls). */
export function route(url) {
  const { pathname, search } = new URL(url, 'http://local'); // also resolves "..", so it cannot slip past
  return { to: SIGNAL.test(pathname) ? 'signal' : WHIP.test(pathname) ? 'whip' : '', path: pathname + search };
}

const free = (listen) => new Promise((done) => {
  const socket = listen((ok) => socket.close(() => done(ok)));
  socket.once('error', () => done(false));
});

/** LiveKit does not start when a TURN port is taken: that part is left out instead, and the host is told. */
export async function checkTurnPorts(cfg) {
  const ext = cfg.external;
  if (!ext.active || !ext.turn || !cfg.livekit.managed) return;
  if (!(await free((ok) => { const s = createSocket('udp4'); s.bind(ext.turnUdpPort, () => ok(true)); return s; }))) {
    ext.turn = false;
    ext.warnings.push('turn_udp_busy');
  } else if (ext.turnTlsPort && !(await free((ok) => createTcpServer().listen(ext.turnTlsPort, () => ok(true))))) {
    ext.turnTlsPort = 0;
    ext.warnings.push('turn_tls_busy');
  }
}

export async function startExternal(cfg, own) {
  const ext = cfg.external;
  const sockets = new Set();
  const state = { trusted: null, trustError: '', remoteSeenAt: 0 };
  const local = new Set(['127.0.0.1', '::1', ...listAddresses().map((a) => a.address)]);
  const target = (to) => (to === 'signal' ? (cfg.livekit.managed ? cfg.livekit.port : 0) : cfg.relay.enabled ? cfg.relay.whipPort : 0);

  const server = createServer(ext.pem, (req, res) => {
    const { to, path } = route(req.url);
    if (!to) return own(req, res);
    if (!target(to) || Number(req.headers['content-length'] ?? 0) > 64 * 1024) return res.writeHead(404).end();
    const up = httpRequest({ host: '127.0.0.1', port: target(to), method: req.method, path, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    up.on('error', () => res.headersSent ? res.destroy() : res.writeHead(502).end());
    req.pipe(up);
  });

  server.on('upgrade', (req, socket, head) => {
    const { to, path } = route(req.url);
    if (to !== 'signal' || !target(to)) return socket.destroy();
    const up = netConnect(target(to), '127.0.0.1', () => {
      let text = `GET ${path} HTTP/1.1\r\n`;
      for (let i = 0; i < req.rawHeaders.length; i += 2) text += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
      up.write(`${text}\r\n`);
      if (head.length) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    for (const [a, b] of [[socket, up], [up, socket]]) {
      sockets.add(a);
      a.on('error', () => b.destroy());
      a.on('close', () => {
        sockets.delete(a);
        b.destroy();
      });
    }
  });
  server.on('secureConnection', (s) => {
    const from = (s.remoteAddress ?? '').replace(/^::ffff:/, '');
    if (!local.has(from)) state.remoteSeenAt = Date.now();
  });

  await new Promise((r, j) => server.once('error', j).listen(ext.port, ext.lanIp, r));

  // The same check a participant's browser makes, against the public certificate authorities this program knows.
  await new Promise((done) => {
    const s = tlsConnect({ host: ext.lanIp, port: ext.port, ...(isIPv4(ext.host) ? {} : { servername: ext.host }), rejectUnauthorized: true }, () => {
      state.trusted = true;
      s.end();
      done();
    });
    s.on('error', (e) => {
      state.trusted = false;
      state.trustError = e.code ?? e.message;
      done();
    });
    s.setTimeout(3000, () => s.destroy(new Error('timeout')));
  });

  return {
    state,
    stop() {
      server.close();
      server.closeAllConnections();
      for (const s of sockets) s.destroy();
    },
  };
}

/** How far participants can be expected to reach, from what can be known without asking an outside service. */
export function reachOf({ publicIp, lanIp }) {
  if (!publicIp) return 'lan';
  const kind = addressKind(publicIp);
  if (kind === 'shared') return 'cgnat';
  if (kind !== 'public') return 'not_public';
  return publicIp === lanIp ? 'direct' : 'forward';
}

/** What the host is shown. */
export async function externalStatus(cfg, running) {
  const ext = cfg.external;
  const out = {
    enabled: !!ext.enabled,
    active: !!ext.active,
    problems: ext.problems ?? [],
    warnings: ext.warnings ?? [],
    addresses: listAddresses(),
  };
  if (!ext.active) return out;
  const names = isIPv4(ext.host) ? [ext.host] : await lookup(ext.host, { all: true, family: 4 }).then((l) => l.map((a) => a.address), () => []);
  const turn = cfg.livekit.managed && ext.turn;
  return {
    ...out,
    url: cfg.publicUrl,
    lanIp: ext.lanIp,
    publicIp: ext.publicIp,
    reach: reachOf(ext),
    certExpires: ext.certExpires,
    trusted: running?.state.trusted ?? null,
    trustError: running?.state.trustError ?? '',
    remoteSeenAt: running?.state.remoteSeenAt ?? 0,
    dns: names,
    dnsOk: names.includes(ext.publicIp || ext.lanIp),
    turn: { udp: turn ? ext.turnUdpPort : 0, tls: turn ? ext.turnTlsPort : 0 },
    externalLivekit: !cfg.livekit.managed,
    ports: [
      { port: ext.port, protocol: 'TCP', use: 'web' },
      ...(cfg.livekit.managed ? [{ port: cfg.livekit.tcpPort, protocol: 'TCP', use: 'media' }, { port: cfg.livekit.udpPort, protocol: 'UDP', use: 'media' }] : []),
      ...(turn ? [{ port: ext.turnUdpPort, protocol: 'UDP', use: 'turn' }] : []),
      // Browsers are always told port 443 for TURN over TLS.
      ...(turn && ext.turnTlsPort ? [{ port: 443, to: ext.turnTlsPort, protocol: 'TCP', use: 'turn' }] : []),
      ...(cfg.relay.enabled ? [{ port: cfg.relay.srtPort, protocol: 'UDP', use: 'obs_srt' }, { port: cfg.relay.whipUdpPort, protocol: 'UDP', use: 'obs_whip' }] : []),
    ],
  };
}
