'use client';

// Durable listener IP, session, and GeoIP location history over time.
// Renders an interactive equirectangular location map, top locations breakdown,
// and searchable/exportable Sessions and By-IP tables inside Admin -> Stats.

import { useMemo, useState } from 'react';
import { clientLabel } from '../../../lib/clientLabel';
import { fmtConnected } from '../../../lib/clientLabel';
import { countryName } from '../dash/types';
import CountryMark from './CountryMark';
import { Seg } from '../ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { Bar, Cell, CellGrid, Hint, LABEL, MetricCell, NOTE, Panel, PanelHead, SUB } from './parts';
import { fmtInt } from './format';
import type { ListenerHistoryResponse, ListenerIpRollup, ListenerLocationRollup, ListenerSession } from './types';

export const HISTORY_RANGE_OPTIONS = [
  { id: '1440', label: '24h' },
  { id: '10080', label: '7d' },
  { id: '43200', label: '30d' },
  { id: '0', label: 'All' },
];

const VIEW_TABS = [
  { id: 'sessions', label: 'Sessions' },
  { id: 'ips', label: 'By IP' },
];

// Simplified equirectangular continent silhouettes on a 720x360 grid
// (lon: [-180, 180] -> [0, 720], lat: [90, -90] -> [0, 360]).
const CONTINENT_PATHS = [
  // North America + Central America
  'M 52 56 L 116 42 L 194 40 L 254 54 L 246 86 L 216 112 L 196 138 L 166 154 L 182 174 L 160 176 L 136 152 L 116 130 L 90 96 L 56 76 Z',
  // Greenland
  'M 244 26 L 296 22 L 314 44 L 274 62 L 244 48 Z',
  // South America
  'M 192 178 L 236 184 L 268 206 L 264 242 L 236 286 L 222 326 L 204 320 L 200 264 L 184 220 Z',
  // Europe
  'M 332 82 L 368 62 L 418 60 L 444 76 L 434 102 L 398 112 L 362 114 L 336 106 Z',
  // Africa
  'M 334 124 L 388 122 L 432 146 L 446 182 L 424 234 L 400 266 L 378 262 L 368 214 L 336 182 L 326 146 Z',
  // Asia
  'M 426 60 L 518 44 L 616 54 L 664 76 L 642 114 L 604 142 L 568 168 L 534 176 L 502 158 L 468 160 L 432 136 L 422 96 Z',
  // SE Asia / Indonesia archipelagos
  'M 556 180 L 584 184 L 606 196 L 580 202 L 552 194 Z',
  // Australia
  'M 578 228 L 626 224 L 650 250 L 638 280 L 598 282 L 574 256 Z',
];

function formatLocLabel(loc: { city?: string; region?: string; country?: string }): string {
  const parts = [loc.city, loc.region, loc.country ? countryName(loc.country) : undefined].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Unknown location';
}

function formatTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function csvCell(value: string | number | undefined | null): string {
  const s = String(value ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadSessionsCsv(sessions: ListenerSession[]) {
  const header = ['Started', 'Ended', 'Active', 'DurationSec', 'IP', 'Country', 'Region', 'City', 'Latitude', 'Longitude', 'Player', 'Mount', 'UserAgent'];
  const rows = sessions.map((s) => [
    s.startedAt,
    s.endedAt ?? '',
    s.active ? 'true' : 'false',
    s.durationSeconds,
    s.ip,
    s.country ?? '',
    s.region ?? '',
    s.city ?? '',
    s.latitude ?? '',
    s.longitude ?? '',
    clientLabel(s.userAgent),
    s.mount,
    s.userAgent,
  ].map(csvCell).join(','));
  const csv = [header.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `subwave-listener-history-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function LocationMap({ locations, onSelectLocation }: {
  locations: ListenerLocationRollup[];
  onSelectLocation: (query: string) => void;
}) {
  const plotted = useMemo(
    () => locations.filter((l) => typeof l.latitude === 'number' && typeof l.longitude === 'number'),
    [locations],
  );
  const [hovered, setHovered] = useState<ListenerLocationRollup | null>(null);

  return (
    <div className="relative">
      <svg
        viewBox="0 0 720 360"
        className="block h-[220px] w-full border border-separator-strong bg-[color-mix(in_oklab,var(--card-bg)_88%,var(--ink)_4%)]"
        role="img"
        aria-label="Listener locations map"
      >
        {[-120, -60, 0, 60, 120].map((lon) => {
          const x = ((lon + 180) / 360) * 720;
          return (
            <line
              key={`lon-${lon}`}
              x1={x}
              y1={0}
              x2={x}
              y2={360}
              className="stroke-[color-mix(in_oklab,var(--ink)_10%,transparent)] stroke-[0.5]"
            />
          );
        })}
        {[-60, -30, 0, 30, 60].map((lat) => {
          const y = ((90 - lat) / 180) * 360;
          return (
            <line
              key={`lat-${lat}`}
              x1={0}
              y1={y}
              x2={720}
              y2={y}
              className="stroke-[color-mix(in_oklab,var(--ink)_10%,transparent)] stroke-[0.5]"
            />
          );
        })}
        {CONTINENT_PATHS.map((d, idx) => (
          <path
            key={idx}
            d={d}
            className="fill-[color-mix(in_oklab,var(--ink)_10%,transparent)] stroke-[color-mix(in_oklab,var(--ink)_26%,transparent)] stroke-[0.8]"
          />
        ))}
        {plotted.map((loc) => {
          const cx = ((loc.longitude! + 180) / 360) * 720;
          const cy = ((90 - loc.latitude!) / 180) * 360;
          const r = Math.min(13, 3.8 + Math.sqrt(loc.sessions) * 1.5);
          const isLive = loc.activeSessions > 0;
          const label = formatLocLabel(loc);
          return (
            <g
              key={loc.key}
              className="cursor-pointer"
              onMouseEnter={() => setHovered(loc)}
              onMouseLeave={() => setHovered((prev) => (prev?.key === loc.key ? null : prev))}
              onClick={() => onSelectLocation(loc.city || loc.country || '')}
            >
              <title>{`${label} · ${loc.sessions} sessions · ${loc.uniqueIps} unique IPs · ${fmtConnected(loc.listenSeconds)}`}</title>
              {isLive && (
                <circle
                  cx={cx}
                  cy={cy}
                  r={r + 4}
                  className="fill-[color-mix(in_oklab,var(--vermilion)_25%,transparent)]"
                />
              )}
              <circle
                cx={cx}
                cy={cy}
                r={r}
                className={isLive
                  ? 'fill-vermilion stroke-[var(--card-bg)] stroke-[1.2]'
                  : 'fill-[var(--accent)] stroke-[var(--card-bg)] stroke-[1.2] opacity-85 hover:opacity-100'}
              />
            </g>
          );
        })}
      </svg>
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-muted">
        <span>
          {hovered
            ? `${formatLocLabel(hovered)} — ${fmtInt(hovered.sessions)} sessions · ${fmtInt(hovered.uniqueIps)} IPs · ${fmtConnected(hovered.listenSeconds)}`
            : plotted.length
              ? `${fmtInt(plotted.length)} mapped location${plotted.length === 1 ? '' : 's'} (click a pin to filter)`
              : 'No coordinates recorded in this window yet'}
        </span>
        <span className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block size-2 rounded-full bg-vermilion" /> live
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block size-2 rounded-full bg-[var(--accent)]" /> historical
          </span>
        </span>
      </div>
    </div>
  );
}

function SessionsTable({ sessions, onFilterIp }: {
  sessions: ListenerSession[];
  onFilterIp: (ip: string) => void;
}) {
  if (!sessions.length) {
    return (
      <div className="flex h-28 items-center justify-center">
        <Hint>no recorded sessions in this window yet</Hint>
      </div>
    );
  }
  return (
    <ScrollArea className="h-[340px]">
      <table className="w-full border-collapse text-left text-[12px]">
        <thead className="sticky top-0 z-10 border-b border-ink bg-[var(--card-bg)] font-mono text-[10px] tracking-[0.14em] text-muted uppercase">
          <tr>
            <th className="px-4 py-2 font-normal">Started</th>
            <th className="px-3 py-2 font-normal">Duration</th>
            <th className="px-3 py-2 font-normal">IP Address</th>
            <th className="px-3 py-2 font-normal">Location</th>
            <th className="px-3 py-2 font-normal">Player</th>
            <th className="px-4 py-2 font-normal">Mount</th>
          </tr>
        </thead>
        <tbody>
          {sessions.map((s) => (
            <tr key={s.id} className="border-b border-separator-soft hover:bg-[color-mix(in_oklab,var(--ink)_4%,transparent)]">
              <td className="px-4 py-2 font-mono whitespace-nowrap">
                {s.active ? (
                  <span className="inline-flex items-center gap-1.5 font-bold text-vermilion">
                    <span className="inline-block size-1.5 rounded-full bg-vermilion" />
                    LIVE · {formatTimestamp(s.startedAt)}
                  </span>
                ) : (
                  <span className="text-muted">{formatTimestamp(s.startedAt)}</span>
                )}
              </td>
              <td className="px-3 py-2 font-mono font-bold whitespace-nowrap tabular-nums">
                {fmtConnected(s.durationSeconds)}
              </td>
              <td className="px-3 py-2 font-mono whitespace-nowrap">
                <button
                  type="button"
                  onClick={() => onFilterIp(s.ip)}
                  className="cursor-pointer border-0 bg-transparent p-0 font-mono text-[12px] text-ink underline-offset-2 hover:underline"
                  title="Filter by this IP"
                >
                  {s.ip}
                </button>
              </td>
              <td className="px-3 py-2">
                <div className="flex items-center gap-2">
                  {s.country ? <CountryMark code={s.country} /> : <span className="w-[18px] text-center text-muted">·</span>}
                  <span className="truncate" title={formatLocLabel(s)}>
                    {formatLocLabel(s)}
                  </span>
                </div>
              </td>
              <td className="px-3 py-2 whitespace-nowrap">
                <span title={s.userAgent || undefined}>
                  {clientLabel(s.userAgent)}
                  {s.connections > 1 && <span className="ml-1 font-mono text-[10px] text-muted">×{s.connections}</span>}
                </span>
              </td>
              <td className="px-4 py-2 font-mono text-[11px] whitespace-nowrap text-muted">{s.mount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollArea>
  );
}

function IpsTable({ ips, onFilterIp }: {
  ips: ListenerIpRollup[];
  onFilterIp: (ip: string) => void;
}) {
  if (!ips.length) {
    return (
      <div className="flex h-28 items-center justify-center">
        <Hint>no IP addresses recorded in this window yet</Hint>
      </div>
    );
  }
  return (
    <ScrollArea className="h-[340px]">
      <table className="w-full border-collapse text-left text-[12px]">
        <thead className="sticky top-0 z-10 border-b border-ink bg-[var(--card-bg)] font-mono text-[10px] tracking-[0.14em] text-muted uppercase">
          <tr>
            <th className="px-4 py-2 font-normal">IP Address</th>
            <th className="px-3 py-2 font-normal">Location</th>
            <th className="px-3 py-2 text-right font-normal">Sessions</th>
            <th className="px-3 py-2 text-right font-normal">Listen Time</th>
            <th className="px-3 py-2 font-normal">Last Seen</th>
            <th className="px-4 py-2 font-normal">Players</th>
          </tr>
        </thead>
        <tbody>
          {ips.map((row) => (
            <tr key={row.ip} className="border-b border-separator-soft hover:bg-[color-mix(in_oklab,var(--ink)_4%,transparent)]">
              <td className="px-4 py-2 font-mono whitespace-nowrap">
                <button
                  type="button"
                  onClick={() => onFilterIp(row.ip)}
                  className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 font-mono text-[12px] text-ink underline-offset-2 hover:underline"
                  title="Filter by this IP"
                >
                  {row.activeSessions > 0 && <span className="inline-block size-1.5 rounded-full bg-vermilion" />}
                  {row.ip}
                </button>
              </td>
              <td className="px-3 py-2">
                <div className="flex items-center gap-2">
                  {row.country ? <CountryMark code={row.country} /> : <span className="w-[18px] text-center text-muted">·</span>}
                  <span className="truncate" title={formatLocLabel(row)}>
                    {formatLocLabel(row)}
                  </span>
                </div>
              </td>
              <td className="px-3 py-2 text-right font-mono font-bold tabular-nums">{fmtInt(row.sessions)}</td>
              <td className="px-3 py-2 text-right font-mono whitespace-nowrap tabular-nums">{fmtConnected(row.listenSeconds)}</td>
              <td className="px-3 py-2 font-mono whitespace-nowrap text-muted">{formatTimestamp(row.lastSeenAt)}</td>
              <td className="px-4 py-2 text-[11px] text-muted">
                <span className="line-clamp-1" title={row.devices.join(', ')}>
                  {[...new Set(row.devices.map(clientLabel))].join(', ') || '—'}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollArea>
  );
}

export function ListenerHistory({
  history,
  range,
  onRange,
  search,
  onSearch,
}: {
  history: ListenerHistoryResponse | null;
  range: string;
  onRange: (id: string) => void;
  search: string;
  onSearch: (value: string) => void;
}) {
  const [view, setView] = useState<'sessions' | 'ips'>('sessions');

  const summary = history?.summary;
  const locations = history?.byLocation ?? [];
  const ips = history?.byIp ?? [];
  const sessions = history?.sessions ?? [];
  const maxLocSessions = locations[0]?.sessions || 1;
  const geoip = history?.geoip;

  return (
    <Panel className="mt-3">
      <PanelHead
        title="Listener history & locations"
        sub={geoip?.ok ? 'GeoIP city lookup active' : geoip?.path ? `GeoIP unavailable (${geoip.error || 'error'})` : 'GeoIP database not configured'}
        right={(
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <Input
                value={search}
                onChange={(e) => onSearch(e.target.value)}
                placeholder="Filter IP, city, country, player…"
                className="h-7 w-48 font-mono text-[11px] sm:w-56"
                aria-label="Filter listener history"
              />
              {search && (
                <Button variant="ghost" size="sm" onClick={() => onSearch('')}>
                  Clear
                </Button>
              )}
            </div>
            <Seg value={range} options={HISTORY_RANGE_OPTIONS} onChange={onRange} aria-label="History range" />
            <Button
              variant="outline"
              size="sm"
              disabled={!sessions.length}
              onClick={() => downloadSessionsCsv(sessions)}
            >
              Export CSV
            </Button>
          </div>
        )}
      />

      {history == null ? (
        <div className="p-[18px]">
          <Skeleton className="h-[260px] w-full" />
        </div>
      ) : history.error ? (
        <div className="p-[18px]">
          <Hint>{history.error}</Hint>
        </div>
      ) : (
        <>
          <CellGrid min={170} className="border-b border-ink">
            <MetricCell
              label="Sessions"
              value={fmtInt(summary?.totalSessions)}
              sub={summary?.activeSessions ? `${fmtInt(summary.activeSessions)} active now` : undefined}
              tone={summary?.activeSessions ? 'accent' : 'ink'}
            />
            <MetricCell label="Unique IPs" value={fmtInt(summary?.uniqueIps)} />
            <MetricCell label="Listen time" value={fmtConnected(summary?.totalListenSeconds ?? 0)} />
            <MetricCell
              label="Locations"
              value={`${fmtInt(summary?.countries)} / ${fmtInt(summary?.cities)}`}
              sub="countries / cities"
            />
          </CellGrid>

          <CellGrid min={360} className="border-b border-ink">
            <Cell className="gap-2.5 px-[18px] py-4">
              <span className={LABEL}>Listener map</span>
              <LocationMap locations={locations} onSelectLocation={(q) => onSearch(q)} />
            </Cell>

            <Cell className="gap-2.5 px-[18px] py-4">
              <div className="flex items-baseline justify-between gap-2">
                <span className={LABEL}>Top locations</span>
                <span className={NOTE}>by listen time</span>
              </div>
              {locations.length === 0 ? (
                <Hint>none recorded yet</Hint>
              ) : (
                <ScrollArea className="h-[220px] pr-2">
                  <div className="grid gap-2">
                    {locations.slice(0, 25).map((loc, i) => {
                      const label = formatLocLabel(loc);
                      return (
                        <button
                          key={loc.key}
                          type="button"
                          onClick={() => onSearch(loc.city || loc.country || '')}
                          className="grid w-full cursor-pointer grid-cols-[24px_minmax(0,1fr)_minmax(44px,84px)_auto] items-center gap-2 border-0 bg-transparent p-0 text-left text-[12px] hover:opacity-85"
                          title={`Filter by ${label}`}
                        >
                          {loc.country ? <CountryMark code={loc.country} /> : <span className="text-center text-muted">·</span>}
                          <span className="truncate">{label}</span>
                          <Bar frac={loc.sessions / maxLocSessions} lead={i === 0} />
                          <span className="font-mono text-[11px] whitespace-nowrap text-muted tabular-nums">
                            <strong className="text-ink">{fmtInt(loc.sessions)}</strong> · {fmtInt(loc.uniqueIps)} IP · {fmtConnected(loc.listenSeconds)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </ScrollArea>
              )}
            </Cell>
          </CellGrid>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-strong px-[18px] py-2.5">
              <div className="flex items-center gap-2">
                <Seg
                  value={view}
                  options={VIEW_TABS}
                  onChange={(v) => setView(v as 'sessions' | 'ips')}
                  aria-label="History view"
                />
                <span className={SUB}>
                  {view === 'sessions'
                    ? `showing ${fmtInt(sessions.length)} newest session${sessions.length === 1 ? '' : 's'}`
                    : `showing ${fmtInt(ips.length)} unique IP${ips.length === 1 ? '' : 's'}`}
                </span>
              </div>
              <span className={NOTE}>persisted across restarts (90d)</span>
            </div>
            {view === 'sessions' ? (
              <SessionsTable sessions={sessions} onFilterIp={(ip) => onSearch(ip)} />
            ) : (
              <IpsTable ips={ips} onFilterIp={(ip) => onSearch(ip)} />
            )}
          </div>
        </>
      )}
    </Panel>
  );
}
