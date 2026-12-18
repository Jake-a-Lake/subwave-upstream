// Durable listener session & IP/location history, reconciled on each 15s
// Icecast monitor poll and persisted to STATE_DIR/listener-sessions.json.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { beaconCountryFor } from './beacon-countries.js';
import { lookupLocation } from './geoip.js';
import { resolveConnectionCountry } from './listener-country.js';
import type { ListenerConnection } from './listeners.js';

const MAX_RETAIN_DAYS = 90;
const MAX_SESSIONS = 20_000;
const HEARTBEAT_FLUSH_MS = 30_000;
const MAX_TABLE_SESSIONS = 500;
const MAX_LOCATIONS = 100;
const MAX_IPS = 200;

export interface ListenerSession {
  id: string;
  clientId?: string;
  ip: string;
  mount: string;
  userAgent: string;
  startedAt: string;
  lastSeenAt: string;
  endedAt: string | null;
  durationSeconds: number;
  connections: number;
  country?: string;
  countrySource?: 'beacon' | 'geoip';
  region?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
}

export interface ListenerLocationRollup {
  key: string;
  country?: string;
  region?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  sessions: number;
  activeSessions: number;
  uniqueIps: number;
  listenSeconds: number;
  lastSeenAt: string;
}

export interface ListenerIpRollup {
  ip: string;
  country?: string;
  region?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
  sessions: number;
  activeSessions: number;
  listenSeconds: number;
  lastSeenAt: string;
  devices: string[];
}

export interface ListenerHistoryResult {
  sinceMinutes: number;
  summary: {
    totalSessions: number;
    activeSessions: number;
    uniqueIps: number;
    totalListenSeconds: number;
    countries: number;
    cities: number;
  };
  byLocation: ListenerLocationRollup[];
  byIp: ListenerIpRollup[];
  sessions: (ListenerSession & { active: boolean })[];
}

let loadedForDir: string | null = null;
let sessions: ListenerSession[] = [];
let dirty = false;
let lastFlushAt = 0;

function storePath(): string {
  return join(config.stateDir, 'listener-sessions.json');
}

function loadIfNeeded(): void {
  if (loadedForDir === config.stateDir) return;
  loadedForDir = config.stateDir;
  sessions = [];
  dirty = false;
  lastFlushAt = 0;
  const path = storePath();
  if (!existsSync(path)) return;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const rawList = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
    for (const row of rawList) {
      if (!row || typeof row !== 'object' || typeof row.ip !== 'string' || typeof row.startedAt !== 'string') {
        continue;
      }
      const lastSeenAt = typeof row.lastSeenAt === 'string' ? row.lastSeenAt : row.startedAt;
      // Sessions still marked active from a prior controller run ended when last seen.
      const endedAt = row.endedAt === null ? lastSeenAt : typeof row.endedAt === 'string' ? row.endedAt : lastSeenAt;
      sessions.push({
        id: typeof row.id === 'string' ? row.id : randomUUID(),
        clientId: typeof row.clientId === 'string' ? row.clientId : undefined,
        ip: row.ip,
        mount: typeof row.mount === 'string' ? row.mount : '/stream.mp3',
        userAgent: typeof row.userAgent === 'string' ? row.userAgent : '',
        startedAt: row.startedAt,
        lastSeenAt,
        endedAt,
        durationSeconds: typeof row.durationSeconds === 'number' && Number.isFinite(row.durationSeconds)
          ? Math.max(0, Math.round(row.durationSeconds))
          : 0,
        connections: typeof row.connections === 'number' && Number.isFinite(row.connections)
          ? Math.max(1, Math.round(row.connections))
          : 1,
        country: typeof row.country === 'string' ? row.country : undefined,
        countrySource: row.countrySource === 'beacon' || row.countrySource === 'geoip' ? row.countrySource : undefined,
        region: typeof row.region === 'string' ? row.region : undefined,
        city: typeof row.city === 'string' ? row.city : undefined,
        latitude: typeof row.latitude === 'number' && Number.isFinite(row.latitude) ? row.latitude : undefined,
        longitude: typeof row.longitude === 'number' && Number.isFinite(row.longitude) ? row.longitude : undefined,
      });
    }
    pruneSessions(Date.now());
  } catch {
    sessions = [];
  }
}

function pruneSessions(nowMs: number): void {
  const cutoffMs = nowMs - MAX_RETAIN_DAYS * 86_400_000;
  sessions = sessions.filter((s) => {
    if (s.endedAt === null) return true;
    const ms = Date.parse(s.lastSeenAt || s.startedAt);
    return !Number.isFinite(ms) || ms >= cutoffMs;
  });
  if (sessions.length > MAX_SESSIONS) {
    // Keep all active plus the newest completed sessions.
    const active = sessions.filter((s) => s.endedAt === null);
    const closed = sessions.filter((s) => s.endedAt !== null).slice(-(MAX_SESSIONS - active.length));
    sessions = [...closed, ...active];
  }
}

function flushToDisk(nowMs: number, force: boolean): void {
  if (!dirty) return;
  if (!force && nowMs - lastFlushAt < HEARTBEAT_FLUSH_MS) return;
  try {
    const path = storePath();
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, sessions }), 'utf8');
    renameSync(tmp, path);
    dirty = false;
    lastFlushAt = nowMs;
  } catch {
    // Best-effort persistence; next poll retries.
  }
}

export function flushListenerHistorySync(): void {
  loadIfNeeded();
  flushToDisk(Date.now(), true);
}

export function hasActiveListenerSessions(): boolean {
  loadIfNeeded();
  return sessions.some((s) => s.endedAt === null);
}

function enrichLocation(session: ListenerSession): void {
  const loc = lookupLocation(session.ip);
  const resolvedCountry = resolveConnectionCountry({
    ip: session.ip,
    beaconLookup: beaconCountryFor,
    geoipLookup: () => loc?.country,
  });
  if (resolvedCountry) {
    session.country = resolvedCountry.country;
    session.countrySource = resolvedCountry.source;
  }
  if (loc) {
    if (loc.region) session.region = loc.region;
    if (loc.city) session.city = loc.city;
    if (loc.latitude !== undefined) session.latitude = loc.latitude;
    if (loc.longitude !== undefined) session.longitude = loc.longitude;
  }
}

function matchesActive(session: ListenerSession, conn: ListenerConnection): boolean {
  if (session.endedAt !== null) return false;
  if (session.ip !== conn.ip || session.mount !== conn.mount) return false;
  if (session.clientId && conn.id) {
    return session.clientId === conn.id;
  }
  if (session.userAgent !== conn.userAgent) return false;
  // Detect disconnect+reconnect between 15s polls when Icecast resets Connected.
  return conn.connectedSeconds >= session.durationSeconds - 10;
}

export function recordListenerConnections(conns: ListenerConnection[], nowMs = Date.now()): void {
  loadIfNeeded();
  const activeIndices = sessions
    .map((s, i) => (s.endedAt === null ? i : -1))
    .filter((i) => i >= 0);

  if (!conns.length && !activeIndices.length) return;

  const nowIso = new Date(nowMs).toISOString();
  const matchedSessionIndices = new Set<number>();
  let lifecycleChanged = false;

  for (const conn of conns) {
    if (!conn.ip) continue;
    let matchIdx = -1;
    for (const idx of activeIndices) {
      if (matchedSessionIndices.has(idx)) continue;
      if (matchesActive(sessions[idx]!, conn)) {
        matchIdx = idx;
        break;
      }
    }

    if (matchIdx >= 0) {
      matchedSessionIndices.add(matchIdx);
      const s = sessions[matchIdx]!;
      const elapsedSec = Math.max(0, Math.round((nowMs - Date.parse(s.startedAt)) / 1000));
      const nextDuration = Math.max(s.durationSeconds, Math.round(conn.connectedSeconds), elapsedSec);
      const prevCountry = s.country;
      const prevCity = s.city;
      s.lastSeenAt = nowIso;
      s.durationSeconds = nextDuration;
      s.connections = Math.max(s.connections, conn.connections ?? 1);
      if (conn.id && !s.clientId) s.clientId = conn.id;
      if (!s.country || !s.city) enrichLocation(s);
      if (s.country !== prevCountry || s.city !== prevCity) lifecycleChanged = true;
      dirty = true;
    } else {
      const startMs = nowMs - Math.max(0, Math.round(conn.connectedSeconds)) * 1000;
      const created: ListenerSession = {
        id: randomUUID(),
        clientId: conn.id,
        ip: conn.ip,
        mount: conn.mount,
        userAgent: conn.userAgent,
        startedAt: new Date(startMs).toISOString(),
        lastSeenAt: nowIso,
        endedAt: null,
        durationSeconds: Math.max(0, Math.round(conn.connectedSeconds)),
        connections: conn.connections ?? 1,
      };
      enrichLocation(created);
      sessions.push(created);
      lifecycleChanged = true;
      dirty = true;
    }
  }

  for (const idx of activeIndices) {
    if (!matchedSessionIndices.has(idx)) {
      const s = sessions[idx]!;
      s.endedAt = nowIso;
      const elapsedSec = Math.max(0, Math.round((nowMs - Date.parse(s.startedAt)) / 1000));
      s.durationSeconds = Math.max(s.durationSeconds, elapsedSec);
      lifecycleChanged = true;
      dirty = true;
    }
  }

  pruneSessions(nowMs);
  flushToDisk(nowMs, lifecycleChanged);
}

function matchesSearch(s: ListenerSession, q: string): boolean {
  if (!q) return true;
  const hay = [
    s.ip,
    s.country ?? '',
    s.region ?? '',
    s.city ?? '',
    s.userAgent,
    s.mount,
  ].join(' ').toLowerCase();
  return hay.includes(q);
}

export function queryListenerHistory({
  sinceMinutes = 1440,
  search = '',
  nowMs = Date.now(),
}: {
  sinceMinutes?: number;
  search?: string;
  nowMs?: number;
} = {}): ListenerHistoryResult {
  loadIfNeeded();
  const cutoffMs = sinceMinutes > 0 ? nowMs - sinceMinutes * 60_000 : 0;
  const q = search.trim().toLowerCase();

  const matching = sessions.filter((s) => {
    if (cutoffMs > 0) {
      const endMs = s.endedAt === null ? nowMs : Date.parse(s.lastSeenAt || s.startedAt);
      if (Number.isFinite(endMs) && endMs < cutoffMs) return false;
    }
    return matchesSearch(s, q);
  });

  const ipSet = new Set<string>();
  const countrySet = new Set<string>();
  const citySet = new Set<string>();
  let totalListenSeconds = 0;
  let activeSessions = 0;

  const locMap = new Map<string, ListenerLocationRollup & { _ips: Set<string> }>();
  const ipMap = new Map<string, ListenerIpRollup & { _devices: Set<string> }>();

  for (const s of matching) {
    ipSet.add(s.ip);
    totalListenSeconds += s.durationSeconds;
    const isActive = s.endedAt === null;
    if (isActive) activeSessions += 1;
    if (s.country) countrySet.add(s.country);
    if (s.city) citySet.add(`${s.city}|${s.region ?? ''}|${s.country ?? ''}`);

    const locKey = `${s.country ?? ''}|${s.region ?? ''}|${s.city ?? ''}`;
    let locEntry = locMap.get(locKey);
    if (!locEntry) {
      locEntry = {
        key: locKey || 'unknown',
        country: s.country,
        region: s.region,
        city: s.city,
        latitude: s.latitude,
        longitude: s.longitude,
        sessions: 0,
        activeSessions: 0,
        uniqueIps: 0,
        listenSeconds: 0,
        lastSeenAt: s.lastSeenAt,
        _ips: new Set<string>(),
      };
      locMap.set(locKey, locEntry);
    }
    locEntry.sessions += 1;
    if (isActive) locEntry.activeSessions += 1;
    locEntry.listenSeconds += s.durationSeconds;
    locEntry._ips.add(s.ip);
    if (s.lastSeenAt > locEntry.lastSeenAt) locEntry.lastSeenAt = s.lastSeenAt;
    if (locEntry.latitude === undefined && s.latitude !== undefined) locEntry.latitude = s.latitude;
    if (locEntry.longitude === undefined && s.longitude !== undefined) locEntry.longitude = s.longitude;

    let ipEntry = ipMap.get(s.ip);
    if (!ipEntry) {
      ipEntry = {
        ip: s.ip,
        country: s.country,
        region: s.region,
        city: s.city,
        latitude: s.latitude,
        longitude: s.longitude,
        sessions: 0,
        activeSessions: 0,
        listenSeconds: 0,
        lastSeenAt: s.lastSeenAt,
        devices: [],
        _devices: new Set<string>(),
      };
      ipMap.set(s.ip, ipEntry);
    }
    ipEntry.sessions += 1;
    if (isActive) ipEntry.activeSessions += 1;
    ipEntry.listenSeconds += s.durationSeconds;
    if (s.userAgent) ipEntry._devices.add(s.userAgent);
    if (s.lastSeenAt >= ipEntry.lastSeenAt) {
      ipEntry.lastSeenAt = s.lastSeenAt;
      if (s.country) ipEntry.country = s.country;
      if (s.region) ipEntry.region = s.region;
      if (s.city) ipEntry.city = s.city;
      if (s.latitude !== undefined) ipEntry.latitude = s.latitude;
      if (s.longitude !== undefined) ipEntry.longitude = s.longitude;
    }
  }

  const byLocation = [...locMap.values()]
    .map(({ _ips, ...rest }) => ({ ...rest, uniqueIps: _ips.size }))
    .sort((a, b) => b.listenSeconds - a.listenSeconds || b.sessions - a.sessions)
    .slice(0, MAX_LOCATIONS);

  const byIp = [...ipMap.values()]
    .map(({ _devices, ...rest }) => ({ ...rest, devices: [..._devices].slice(0, 6) }))
    .sort((a, b) => b.activeSessions - a.activeSessions || b.lastSeenAt.localeCompare(a.lastSeenAt))
    .slice(0, MAX_IPS);

  const newestFirst = [...matching]
    .sort((a, b) => {
      if ((a.endedAt === null) !== (b.endedAt === null)) return a.endedAt === null ? -1 : 1;
      return b.startedAt.localeCompare(a.startedAt);
    })
    .slice(0, MAX_TABLE_SESSIONS)
    .map((s) => ({ ...s, active: s.endedAt === null }));

  return {
    sinceMinutes,
    summary: {
      totalSessions: matching.length,
      activeSessions,
      uniqueIps: ipSet.size,
      totalListenSeconds,
      countries: countrySet.size,
      cities: citySet.size,
    },
    byLocation,
    byIp,
    sessions: newestFirst,
  };
}
