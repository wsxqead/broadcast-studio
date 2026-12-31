// Server rules against the real local LiveKit and relay: node --test apps/collab-server/test
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { startServer } from '../src/server.mjs';

const data = mkdtempSync(join(tmpdir(), 'collab-test-'));
const cfg = loadConfig(data, { port: 7990, livekit: { port: 7980, tcpPort: 7981, udpPort: 7982 }, relay: { srtPort: 8990, rtmpPort: 1996, whipPort: 8989, whipUdpPort: 8289, apiPort: 9996 } });
let app;

const call = async (method, path, { host, ticket, body } = {}) => {
  const res = await fetch(`${cfg.publicUrl}${path}`, {
    method,
    headers: { ...(host ? { authorization: `Bearer ${cfg.secrets.hostKey}` } : {}), ...(ticket ? { 'x-ticket': ticket } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { ...(await res.json()), status: res.status }; // the HTTP status wins over a field of the same name
};
const claims = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url'));
const codeOf = (url) => url.split('#')[1];

before(async () => {
  app = await startServer(cfg);
});
after(() => {
  app?.stop();
  setTimeout(() => rmSync(data, { recursive: true, force: true }), 500).unref();
});

test('only the host key makes rooms', async () => {
  assert.equal((await call('POST', '/api/rooms', { body: { name: 'x' } })).status, 401);
  assert.equal((await call('GET', '/api/rooms')).error, 'host_key_required');
});

test('invite, lobby, approval, limits, kick and close', async () => {
  const room = await call('POST', '/api/rooms', { host: true, body: { name: '금요 합방', maxParticipants: 3 } });
  assert.equal(room.status, 200);
  assert.equal(room.maxParticipants, 3);
  assert.equal(claims(room.host.token).video.canPublish, true);

  assert.equal((await call('POST', '/api/join', { body: { code: 'wrong', name: 'a' } })).error, 'bad_invite');
  const code = codeOf(room.inviteUrl);
  const a = await call('POST', '/api/join', { body: { code, name: 'a' } });
  const b = await call('POST', '/api/join', { body: { code, name: 'b', kind: 'external' } });
  const c = await call('POST', '/api/join', { body: { code, name: 'c' } });
  const me = (g) => call('GET', `/api/me/${g.roomId}/${g.participantId}`, { ticket: g.ticket });
  assert.equal((await me(a)).status, 200);
  assert.equal((await me(a)).token, undefined, 'no token before approval');
  assert.equal((await call('GET', `/api/me/${a.roomId}/${a.participantId}`, { ticket: b.ticket })).error, 'bad_ticket');

  const act = (g, action) => call('POST', `/api/rooms/${room.id}/participants/${g.participantId}/${action}`, { host: true });
  assert.equal((await act(a, 'approve')).status, 200);
  assert.equal((await act(b, 'approve')).status, 200);
  assert.equal((await act(c, 'approve')).error, 'room_full');
  const mine = await me(a);
  assert.equal(claims(mine.token).video.room, room.id);
  assert.equal(claims(mine.token).video.hidden, undefined);
  assert.ok(!claims(mine.token).video.roomAdmin);

  // The source page sees one approved guest and may not publish.
  const info = await call('GET', `/api/rooms/${room.id}`, { host: true });
  const sourceUrl = info.participants.find((p) => p.id === a.participantId).sourceUrl;
  const q = new URLSearchParams(sourceUrl.split('#')[1]);
  const src = await call('POST', '/api/source', { body: { roomId: q.get('r'), participantId: q.get('p'), key: q.get('k') } });
  assert.equal(claims(src.token).video.canPublish, false);
  assert.equal(claims(src.token).video.hidden, true);
  assert.equal((await call('POST', '/api/source', { body: { roomId: q.get('r'), participantId: q.get('p'), key: 'no' } })).error, 'bad_source_key');

  // Relay credentials work only for their own path and only while approved.
  const relay = (await act(b, 'relay')).relay;
  const publish = new URL(relay.srt.replace('srt:', 'http:')).searchParams.get('streamid').split(':');
  const auth = (over) => fetch(`${cfg.publicUrl}/internal/mtx-auth`, { method: 'POST', body: JSON.stringify({ action: 'publish', path: publish[1], user: publish[2], password: publish[3], ...over }) }).then((r) => r.status);
  assert.equal(await auth({}), 200);
  assert.equal(await auth({ password: 'no' }), 401);
  assert.equal(await auth({ action: 'read' }), 401, 'the publisher cannot read');
  assert.equal(await auth({ path: `guest/${a.participantId}` }), 401);

  await act(b, 'kick');
  assert.equal((await me(b)).status, 200);
  assert.equal((await me(b)).token, undefined);
  assert.equal(await auth({}), 401, 'kicked: the relay path is closed');
  assert.equal((await act(b, 'approve')).error, 'not_waiting');
  assert.equal((await act(c, 'approve')).status, 200, 'a seat is free again');

  const renewed = await call('POST', `/api/rooms/${room.id}/invite`, { host: true });
  assert.notEqual(renewed.inviteUrl, room.inviteUrl);
  assert.equal((await call('POST', '/api/join', { body: { code, name: 'd' } })).error, 'bad_invite');

  assert.equal((await call('DELETE', `/api/rooms/${room.id}`, { host: true })).status, 200);
  assert.equal((await call('GET', `/api/me/${a.roomId}/${a.participantId}`, { ticket: a.ticket })).token, undefined);
  assert.equal((await call('POST', '/api/source', { body: { roomId: q.get('r'), participantId: q.get('p'), key: q.get('k') } })).error, 'bad_source_key');
});

test('the participant limit is a setting, not four', async () => {
  const room = await call('POST', '/api/rooms', { host: true, body: { name: 'eight', maxParticipants: 8 } });
  assert.equal(room.maxParticipants, 8);
  assert.equal((await call('POST', '/api/rooms', { host: true, body: { name: 'x', maxParticipants: 99 } })).error, 'bad_max_participants');
  assert.equal((await call('POST', '/api/rooms', { host: true, body: { name: 'd' } })).maxParticipants, 4);
});
