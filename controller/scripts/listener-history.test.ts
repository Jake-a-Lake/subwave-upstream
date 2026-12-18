import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../src/config.js';
import {
  flushListenerHistorySync,
  queryListenerHistory,
  recordListenerConnections,
} from '../src/broadcast/listener-history.js';
import { groupConnections } from '../src/broadcast/listeners.js';

test('listener-history tracks sessions, Safari pairing, reconnects, search, and rollups', () => {
  const t0 = Date.parse('2026-12-18T12:00:00.000Z');

  // Poll 1: Safari client with 2 sockets + VLC client
  const grouped1 = groupConnections([
    { id: '101', ip: '203.0.113.10', mount: '/stream.mp3', userAgent: 'AppleCoreMedia/1.0', connectedSeconds: 12 },
    { id: '102', ip: '203.0.113.10', mount: '/stream.mp3', userAgent: 'AppleCoreMedia/1.0', connectedSeconds: 10 },
    { id: '103', ip: '198.51.100.42', mount: '/stream.mp3', userAgent: 'VLC/3.0.20', connectedSeconds: 30 },
  ]);
  assert.equal(grouped1.length, 2);
  recordListenerConnections(grouped1, t0);

  let res = queryListenerHistory({ sinceMinutes: 1440, nowMs: t0 });
  assert.equal(res.summary.totalSessions, 2);
  assert.equal(res.summary.activeSessions, 2);
  assert.equal(res.summary.uniqueIps, 2);

  // Poll 2 (+60s): Safari still listening, VLC disconnected
  recordListenerConnections([
    { id: '101', ip: '203.0.113.10', mount: '/stream.mp3', userAgent: 'AppleCoreMedia/1.0', connectedSeconds: 72, connections: 2 },
  ], t0 + 60_000);

  res = queryListenerHistory({ sinceMinutes: 1440, nowMs: t0 + 60_000 });
  assert.equal(res.summary.activeSessions, 1);
  assert.equal(res.summary.totalSessions, 2);
  const vlc = res.sessions.find((s) => s.ip === '198.51.100.42');
  assert.ok(vlc);
  assert.equal(vlc.active, false);
  assert.equal(vlc.durationSeconds, 90); // 30s initial + 60s elapsed before disconnect

  // Poll 3 (+120s): VLC reconnects with new client id -> creates a 3rd session
  recordListenerConnections([
    { id: '101', ip: '203.0.113.10', mount: '/stream.mp3', userAgent: 'AppleCoreMedia/1.0', connectedSeconds: 132, connections: 2 },
    { id: '205', ip: '198.51.100.42', mount: '/stream.mp3', userAgent: 'VLC/3.0.20', connectedSeconds: 5, connections: 1 },
  ], t0 + 120_000);

  res = queryListenerHistory({ sinceMinutes: 1440, nowMs: t0 + 120_000 });
  assert.equal(res.summary.totalSessions, 3);
  assert.equal(res.summary.activeSessions, 2);
  assert.equal(res.summary.uniqueIps, 2);
  assert.equal(res.byIp.length, 2);

  // Search filter
  const filtered = queryListenerHistory({ sinceMinutes: 1440, search: '198.51.100.42', nowMs: t0 + 120_000 });
  assert.equal(filtered.summary.totalSessions, 2);
  assert.equal(filtered.summary.uniqueIps, 1);

  // Persisted to STATE_DIR/listener-sessions.json
  flushListenerHistorySync();
  const file = join(config.stateDir, 'listener-sessions.json');
  assert.equal(existsSync(file), true);
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(raw.sessions.length, 3);
});
