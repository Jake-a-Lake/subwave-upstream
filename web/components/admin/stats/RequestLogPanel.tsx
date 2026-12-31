'use client';

// Durable listener-request dashboard inside Admin -> Stats.
// Shows each request's timestamp, submitted name, source (browser/Alexa),
// IP address, GeoIP location (when available), request text, matched track,
// and resolution status, with range filtering, search, and CSV export.

import { useMemo, useState } from 'react';
import { countryName } from '../dash/types';
import CountryMark from './CountryMark';
import { Seg } from '../ui';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Skeleton } from '@/components/ui/skeleton';
import { Cell, CellGrid, Hint, LABEL, MetricCell, NOTE, Panel, PanelHead } from './parts';
import { fmtInt } from './format';
import type { RequestLogEntry, RequestLogResponse } from './types';

const RANGE_OPTIONS = [
  { id: '1440', label: '24h' },
  { id: '10080', label: '7d' },
  { id: '43200', label: '30d' },
  { id: '0', label: 'All' },
];

function formatGeo(geo: RequestLogEntry['geo']): string {
  if (!geo) return '';
  return [geo.city, geo.region, geo.country ? countryName(geo.country) : undefined]
    .filter(Boolean)
    .join(', ');
}

function formatTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString(undefined, {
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

function downloadRequestsCsv(rows: RequestLogEntry[]) {
  const header = ['Time', 'Name', 'Source', 'IP', 'Country', 'Region', 'City', 'Request', 'Status', 'MatchedTitle', 'MatchedArtist'];
  const lines = rows.map(r => [
    r.t,
    r.requester ?? '',
    r.source ?? 'browser',
    r.ip ?? '',
    r.geo?.country ?? '',
    r.geo?.region ?? '',
    r.geo?.city ?? '',
    r.text ?? '',
    r.status ?? '',
    r.track?.title ?? '',
    r.track?.artist ?? '',
  ].map(csvCell).join(','));
  const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `subwave-requests-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function RequestLogPanel({ data }: { data: RequestLogResponse | null }) {
  const [range, setRange] = useState('0');
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const list = data?.requests ?? [];
    const mins = Number(range);
    const cutoff = mins > 0 ? Date.now() - mins * 60_000 : 0;
    const q = search.trim().toLowerCase();
    return list.filter(r => {
      if (cutoff > 0) {
        const ms = Date.parse(r.t);
        if (Number.isFinite(ms) && ms < cutoff) return false;
      }
      if (!q) return true;
      const geoText = formatGeo(r.geo).toLowerCase();
      const haystack = [
        r.requester,
        r.ip,
        r.source,
        r.text,
        r.track?.title,
        r.track?.artist,
        geoText,
        r.status,
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }, [data, range, search]);

  const metrics = useMemo(() => {
    const names = new Set<string>();
    const ips = new Set<string>();
    let alexa = 0;
    let browser = 0;
    for (const r of filtered) {
      if (r.requester) names.add(r.requester.toLowerCase());
      if (r.ip) ips.add(r.ip);
      if (r.source === 'alexa') alexa++;
      else browser++;
    }
    return { total: filtered.length, names: names.size, ips: ips.size, alexa, browser };
  }, [filtered]);

  return (
    <section id="stats-requests" className="scroll-mt-[var(--stats-clearance,120px)]">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h2 className="m-0 text-[20px] font-bold tracking-[-0.02em]">Requests</h2>
          <p className={NOTE}>submitted name · IP &amp; GeoIP location · timestamp · matched track</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Seg options={RANGE_OPTIONS} value={range} onChange={setRange} />
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Filter name, IP, place, song…"
            aria-label="Filter requests"
            className="h-8 w-56 text-xs"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => downloadRequestsCsv(filtered)}
            disabled={filtered.length === 0}
          >
            Export CSV
          </Button>
        </div>
      </div>

      <Panel>
        <PanelHead title="Request ledger" sub={data ? `${fmtInt(filtered.length)} shown · durable tail` : 'loading…'} />

        <CellGrid min={180}>
          <MetricCell label="Requests" value={data ? fmtInt(metrics.total) : '—'} />
          <MetricCell label="Unique names" value={data ? fmtInt(metrics.names) : '—'} />
          <MetricCell label="Unique IPs" value={data ? fmtInt(metrics.ips) : '—'} sub="browser requests" />
          <MetricCell
            label="By source"
            value={data ? `${fmtInt(metrics.browser)} / ${fmtInt(metrics.alexa)}` : '—'}
            sub="web / Alexa"
          />
        </CellGrid>

        <Cell className="p-0">
          {!data ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-6 w-full" />
              <Skeleton className="h-6 w-full" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-6 text-center">
              <Hint>No requests match this filter yet.</Hint>
            </div>
          ) : (
            <ScrollArea className="max-h-[460px]">
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead className="sticky top-0 z-10 border-b border-soft-border bg-[var(--card-bg)]">
                    <tr>
                      <th className={`${LABEL} px-4 py-2.5 whitespace-nowrap`}>Time</th>
                      <th className={`${LABEL} px-3 py-2.5 whitespace-nowrap`}>Name</th>
                      <th className={`${LABEL} px-3 py-2.5 whitespace-nowrap`}>Source</th>
                      <th className={`${LABEL} px-3 py-2.5 whitespace-nowrap`}>IP Address</th>
                      <th className={`${LABEL} px-3 py-2.5 whitespace-nowrap`}>Location</th>
                      <th className={`${LABEL} px-3 py-2.5`}>Request / Pick</th>
                      <th className={`${LABEL} px-4 py-2.5 whitespace-nowrap text-right`}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((r, idx) => {
                      const geoLabel = formatGeo(r.geo);
                      return (
                        <tr
                          key={`${r.id ?? idx}-${r.t}`}
                          className="border-b border-soft-border/60 align-top last:border-b-0 hover:bg-field/40"
                        >
                          <td className="px-4 py-2.5 font-mono text-[11px] whitespace-nowrap text-muted">
                            {formatTimestamp(r.t)}
                          </td>
                          <td className="px-3 py-2.5 font-medium whitespace-nowrap text-ink">
                            {r.requester || <span className="text-muted italic">anon</span>}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[10px] tracking-[0.1em] uppercase whitespace-nowrap text-muted">
                            {r.source === 'alexa' ? 'Alexa' : 'Web'}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px] whitespace-nowrap text-ink">
                            {r.ip ? r.ip : <span className="text-muted">{r.source === 'alexa' ? 'via AWS' : '—'}</span>}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap text-ink">
                            {geoLabel ? (
                              <span className="inline-flex items-center gap-1.5">
                                {r.geo?.country && <CountryMark code={r.geo.country} />}
                                <span>{geoLabel}</span>
                              </span>
                            ) : (
                              <span className="text-muted">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="text-ink">{r.text || '—'}</div>
                            {r.track?.title && (
                              <div className="mt-0.5 text-[11px] text-muted">
                                → {r.track.title}{r.track.artist ? ` — ${r.track.artist}` : ''}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-[10px] tracking-[0.1em] uppercase whitespace-nowrap">
                            <span
                              className={
                                r.status === 'resolved'
                                  ? 'text-[var(--accent)]'
                                  : r.status === 'failed'
                                    ? 'text-[var(--danger)]'
                                    : 'text-muted'
                              }
                            >
                              {r.status || '—'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </ScrollArea>
          )}
        </Cell>
      </Panel>
    </section>
  );
}
