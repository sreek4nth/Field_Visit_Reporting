import { useCallback, useEffect, useRef, useState } from 'react';
import {
  api, ApiError, locationStatusLabels, outcomeLabels, placeTypeLabels,
  type Executive, type PlaceType, type ReportQuery, type VisitDetail, type VisitReport,
} from './api';
import { mapsUrlForCapturedLocation } from './mapsLink';

/**
 * Owner Visit Reports (Set 02 02_UI_and_Business_Reference.md, Owner Reports and Owner Visit Detail).
 * Today is the default and refreshes in the foreground; a custom range is a historical view and does not poll.
 */

export const TODAY_POLL_MS = 25_000;
const PAGE_SIZE = 50;

type Mode = 'today' | 'range';

interface Filters {
  mode: Mode;
  from: string;
  to: string;
  executiveId: string;
  placeType: PlaceType | '';
}

const placeTypes = Object.keys(placeTypeLabels) as PlaceType[];

function isDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function toQuery(filters: Filters, page: number): ReportQuery {
  return {
    from: filters.mode === 'range' ? filters.from : undefined,
    to: filters.mode === 'range' ? filters.to : undefined,
    executiveId: filters.executiveId || undefined,
    placeType: filters.placeType || undefined,
    page,
    pageSize: PAGE_SIZE,
  };
}

function rangeError(filters: Filters): string {
  if (filters.mode === 'today') return '';
  if (!isDate(filters.from) || !isDate(filters.to)) return 'Choose a start date and an end date.';
  if (filters.to < filters.from) return 'The end date must be on or after the start date.';
  return '';
}

export function OwnerReports({ onSessionEnded }: { onSessionEnded: () => void }) {
  const [filters, setFilters] = useState<Filters>({ mode: 'today', from: '', to: '', executiveId: '', placeType: '' });
  const [page, setPage] = useState(1);
  const [report, setReport] = useState<VisitReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [lastRefreshed, setLastRefreshed] = useState<Date | null>(null);
  const [executives, setExecutives] = useState<Executive[]>([]);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [download, setDownload] = useState<{ busy: boolean; message: string; failed: boolean }>({ busy: false, message: '', failed: false });

  const requestSeq = useRef(0);
  const invalidRange = rangeError(filters);

  const load = useCallback(async () => {
    if (rangeError(filters)) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    try {
      const result = await api.visitReport(toQuery(filters, page));
      if (seq !== requestSeq.current) return; // a newer request has started
      setReport(result);
      setError('');
      setLastRefreshed(new Date());
    } catch (err) {
      if (seq !== requestSeq.current) return;
      if (err instanceof ApiError && err.status === 401) {
        onSessionEnded();
        return;
      }
      // Keep the previous result on screen and mark it as stale.
      setError(err instanceof ApiError && err.isNetwork
        ? 'Refresh failed: the server could not be reached.'
        : err instanceof ApiError && err.code === 'validation_failed'
          ? Object.values(err.fieldErrors).flat()[0] ?? err.message
          : 'Refresh failed. Try again.');
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
  }, [filters, page, onSessionEnded]);

  // Load whenever filters or page change.
  useEffect(() => {
    void load();
  }, [load]);

  // Today: foreground polling on the first page, plus refresh when the view regains focus.
  useEffect(() => {
    if (filters.mode !== 'today' || detailId) return;
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void load();
    };
    const timer = page === 1 ? window.setInterval(refreshIfVisible, TODAY_POLL_MS) : undefined;
    window.addEventListener('focus', refreshIfVisible);
    document.addEventListener('visibilitychange', refreshIfVisible);
    return () => {
      if (timer) window.clearInterval(timer);
      window.removeEventListener('focus', refreshIfVisible);
      document.removeEventListener('visibilitychange', refreshIfVisible);
    };
  }, [filters.mode, page, detailId, load]);

  // Executive filter options, including inactive executives for history.
  useEffect(() => {
    let cancelled = false;
    api.listExecutives()
      .then((list) => {
        if (!cancelled) setExecutives(list.filter((e) => e.status !== 'pending_activation'));
      })
      .catch((err) => {
        if (err instanceof ApiError && err.status === 401) onSessionEnded();
      });
    return () => {
      cancelled = true;
    };
  }, [onSessionEnded]);

  function change(next: Partial<Filters>) {
    setFilters((current) => {
      const updated = { ...current, ...next };
      // Start a custom range from the date currently shown.
      if (next.mode === 'range' && !current.from && report) {
        updated.from = report.from;
        updated.to = report.to;
      }
      return updated;
    });
    setPage(1);
    setDownload({ busy: false, message: '', failed: false });
  }

  function refresh() {
    if (page !== 1) setPage(1);
    else void load();
  }

  async function exportCsv() {
    setDownload({ busy: true, message: 'Preparing CSV…', failed: false });
    try {
      const { fileName, blob } = await api.exportVisits(toQuery(filters, 1));
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setDownload({ busy: false, message: `Downloaded ${fileName}`, failed: false });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionEnded();
        return;
      }
      setDownload({ busy: false, message: err instanceof ApiError ? err.message : 'The download failed. Try again.', failed: true });
    }
  }

  if (detailId) {
    return <VisitDetailView id={detailId} timeZone={report?.timeZone} onBack={() => setDetailId(null)} onSessionEnded={onSessionEnded} />;
  }

  const zone = report?.timeZone;
  const totalPages = report ? Math.max(1, Math.ceil(report.totalVisits / report.pageSize)) : 1;
  const multiDay = report ? report.from !== report.to : false;

  return (
    <section className="panel" aria-labelledby="reports-title">
      <h1 id="reports-title">Visit Reports</h1>

      <div className="filters">
        <label className="field">
          Date range
          <select value={filters.mode} onChange={(e) => change({ mode: e.target.value as Mode })}>
            <option value="today">Today{report && filters.mode === 'today' ? ` · ${formatDate(report.from)}` : ''}</option>
            <option value="range">Custom range</option>
          </select>
        </label>
        {filters.mode === 'range' && (
          <div className="date-pair">
            <label className="field">
              From
              <input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => change({ from: e.target.value })} />
            </label>
            <label className="field">
              To
              <input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => change({ to: e.target.value })} />
            </label>
          </div>
        )}
        <label className="field">
          Executive
          <select value={filters.executiveId} onChange={(e) => change({ executiveId: e.target.value })}>
            <option value="">All executives</option>
            {executives.map((e) => (
              <option key={e.id} value={e.id}>{e.displayName}{e.status === 'inactive' ? ' (inactive)' : ''}</option>
            ))}
          </select>
        </label>
        <label className="field">
          Place type
          <select value={filters.placeType} onChange={(e) => change({ placeType: e.target.value as PlaceType | '' })}>
            <option value="">All types</option>
            {placeTypes.map((t) => <option key={t} value={t}>{placeTypeLabels[t]}</option>)}
          </select>
        </label>
      </div>
      {invalidRange && <p className="field-error">{invalidRange}</p>}

      <div className="report-toolbar">
        <p className="hint" role="status">
          {zone ?? ''}
          {lastRefreshed && ` · Refreshed at ${formatClock(lastRefreshed)}`}
          {loading && ' · Refreshing…'}
          {filters.mode === 'today' && !error && ' · Updates every 25 seconds'}
        </p>
        <div className="actions">
          <button type="button" onClick={refresh} disabled={loading || !!invalidRange}>{loading ? 'Refreshing…' : 'Refresh'}</button>
          <button type="button" className="secondary" onClick={() => void exportCsv()} disabled={download.busy || !report || !!invalidRange}>
            {download.busy ? 'Preparing…' : 'Download CSV'}
          </button>
        </div>
      </div>
      {error && (
        <p className="error stale" role="alert">
          {error}{report && lastRefreshed ? ` Showing results from ${formatClock(lastRefreshed)}.` : ''}
        </p>
      )}
      {download.message && <p className={download.failed ? 'error' : 'success'} role="status">{download.message}</p>}

      {!report && !error && <p>Loading report…</p>}

      {report && (
        <div className={error ? 'report is-stale' : 'report'}>
          <div className="summary">
            <div className="stat">
              <span className="stat-label">Total visits</span>
              <span className="stat-value">{report.totalVisits}</span>
            </div>
            <div className="stat">
              <span className="stat-label">By day</span>
              {report.byDay.length === 0 ? <span className="subline">None</span> : (
                <ul className="group-list">
                  {report.byDay.map((d) => <li key={d.date}><span>{formatDate(d.date)}</span><strong>{d.count}</strong></li>)}
                </ul>
              )}
            </div>
            <div className="stat">
              <span className="stat-label">By executive</span>
              {report.byExecutive.length === 0 ? <span className="subline">None</span> : (
                <ul className="group-list">
                  {report.byExecutive.map((e) => <li key={e.executiveId}><span>{e.executiveName}</span><strong>{e.count}</strong></li>)}
                </ul>
              )}
            </div>
          </div>

          <h2>Latest visits</h2>
          {report.items.length === 0 ? (
            <p>No visits match these filters.</p>
          ) : (
            <ul className="rows report-rows" aria-label="Visits">
              {report.items.map((v) => (
                <li key={v.id}>
                  <button type="button" className="row report-row" onClick={() => setDetailId(v.id)}>
                    <span className="visit-time">
                      {multiDay && <span className="subline">{formatDate(localDate(v.visitedAtUtc, report.timeZone))}</span>}
                      {formatTime(v.visitedAtUtc, report.timeZone)}
                    </span>
                    <span className="row-main">
                      <strong>{v.placeName}</strong>
                      <span className="subline">{v.executiveName} · {placeTypeLabels[v.placeType]}</span>
                    </span>
                    <span className="row-outcome">{outcomeLabels[v.outcome]}</span>
                    <span className={`badge ${v.locationStatus === 'captured' ? 'badge-active' : 'badge-pending_activation'}`}>
                      {v.locationStatus === 'captured' ? 'Captured' : 'Unavailable'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {report.totalVisits > report.pageSize && (
            <div className="pager">
              <button type="button" className="secondary" disabled={page <= 1 || loading} onClick={() => setPage((p) => p - 1)}>Previous</button>
              <span>Page {report.page} of {totalPages}</span>
              <button type="button" className="secondary" disabled={page >= totalPages || loading} onClick={() => setPage((p) => p + 1)}>Next</button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function VisitDetailView({ id, timeZone, onBack, onSessionEnded }:
  { id: string; timeZone?: string; onBack: () => void; onSessionEnded: () => void }) {
  const [detail, setDetail] = useState<VisitDetail | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'missing' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    api.visitDetail(id)
      .then((d) => {
        if (cancelled) return;
        setDetail(d);
        setState('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) onSessionEnded();
        else setState(err instanceof ApiError && err.status === 404 ? 'missing' : 'failed');
      });
    return () => {
      cancelled = true;
    };
  }, [id, attempt, onSessionEnded]);

  const zone = timeZone;
  // Built only from the detail loaded for this visit ID, so another visit's coordinates are never used.
  const mapsUrl = state === 'ready' && detail && detail.id === id ? mapsUrlForCapturedLocation(detail.location) : null;
  return (
    <section className="panel" aria-labelledby="detail-title">
      <button type="button" className="link-button" onClick={onBack}>← Back to report</button>
      <h1 id="detail-title">Visit detail</h1>
      {state === 'loading' && <p>Loading visit…</p>}
      {state === 'missing' && <p className="error" role="alert">This visit is not available.</p>}
      {state === 'failed' && (
        <p className="error" role="alert">The visit could not be loaded. <button type="button" className="link-button" onClick={() => setAttempt((n) => n + 1)}>Retry</button></p>
      )}
      {state === 'ready' && detail && (
        <dl className="detail">
          <dt>Executive</dt><dd>{detail.executiveName}</dd>
          <dt>Place</dt><dd>{detail.placeName} · {placeTypeLabels[detail.placeType]}</dd>
          <dt>Visit time</dt><dd>{formatDateTime(detail.visitedAtUtc, zone)}</dd>
          <dt>Received by server</dt><dd>{formatDateTime(detail.receivedAtUtc, zone)}</dd>
          <dt>Outcome</dt><dd>{outcomeLabels[detail.outcome]}</dd>
          <dt>Note</dt><dd className="note">{detail.note ?? '—'}</dd>
          <dt>Location</dt>
          <dd>
            <span className={`badge ${detail.location.status === 'captured' ? 'badge-active' : 'badge-pending_activation'}`}>
              {locationStatusLabels[detail.location.status]}
            </span>
            {detail.location.status === 'captured' && detail.location.latitude !== null ? (
              <>
                <span className="coords">
                  {detail.location.latitude.toFixed(6)}, {detail.location.longitude!.toFixed(6)} · accuracy ±{Math.round(detail.location.accuracyMetres!)} m
                </span>
                {mapsUrl && (
                  <a className="maps-link" href={mapsUrl} target="_blank" rel="noopener noreferrer"
                    aria-label="View recorded visit location on Google Maps (opens in a new tab)">
                    View on Google Maps
                  </a>
                )}
              </>
            ) : (
              <span className="coords">No coordinates were recorded for this visit.</span>
            )}
          </dd>
        </dl>
      )}
    </section>
  );
}

function localDate(utc: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(utc));
}

function formatDate(isoDate: string): string {
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${isoDate}T00:00:00Z`));
}

function formatTime(utc: string, timeZone: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', timeZone }).format(new Date(utc));
}

function formatDateTime(utc: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium', timeZone }).format(new Date(utc));
}

function formatClock(date: Date): string {
  return new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(date);
}