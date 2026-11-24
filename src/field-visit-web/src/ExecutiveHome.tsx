import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  api, ApiError, locationStatusLabels, outcomeLabels, placeTypeLabels,
  type MyVisitsToday, type Outcome, type Place, type VisitPayload, type VisitSummary,
} from './api';
import { locationFailureMessages, readLocationOnce, type LocationFailure } from './location';

/**
 * Executive landing view: Record Visit and My Visits (Set 02 01 "Visit states and retries").
 * A save keeps one submission ID and device visit time through location retries, and freezes the full
 * payload before it is sent so an uncertain result can be retried without creating a second visit.
 */

type Phase = 'editing' | 'capturing' | 'location_failed' | 'submitting' | 'uncertain';

interface Draft {
  submissionId: string;
  visitedAtUtc: string;
}

const outcomes = Object.keys(outcomeLabels) as Outcome[];

function newSubmissionId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function rejectionMessage(error: ApiError): string {
  switch (error.code) {
    case 'place_inactive':
      return 'This place is no longer available. Choose another place and save again.';
    case 'not_found':
      return 'This place could not be found. Choose another place and save again.';
    case 'submission_conflict':
      return 'This save was already recorded with different details. Check My Visits before saving again.';
    case 'forbidden':
      return 'Your account cannot record visits.';
    case 'validation_failed':
      return Object.values(error.fieldErrors).flat()[0] ?? error.message;
    default:
      return error.message || 'The visit was not saved. Check the details and try again.';
  }
}

export function ExecutiveHome({ onSessionEnded }: { onSessionEnded: () => void }) {
  const [historyVersion, setHistoryVersion] = useState(0);
  const reloadHistory = useCallback(() => setHistoryVersion((n) => n + 1), []);

  return (
    <>
      <RecordVisit onSessionEnded={onSessionEnded} onSaved={reloadHistory} />
      <MyVisits onSessionEnded={onSessionEnded} version={historyVersion} onRetry={reloadHistory} />
    </>
  );
}

function RecordVisit({ onSessionEnded, onSaved }: { onSessionEnded: () => void; onSaved: () => void }) {
  // Place lookup
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [placesError, setPlacesError] = useState('');
  const [placesAttempt, setPlacesAttempt] = useState(0);

  // Form fields
  const [place, setPlace] = useState<Place | null>(null);
  const [outcome, setOutcome] = useState<Outcome | ''>('');
  const [note, setNote] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ place?: string; outcome?: string; note?: string }>({});

  // Save state
  const [phase, setPhase] = useState<Phase>('editing');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [frozen, setFrozen] = useState<VisitPayload | null>(null);
  const [locationFailure, setLocationFailure] = useState<LocationFailure | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const busy = phase === 'capturing' || phase === 'submitting';
  const locked = phase !== 'editing';

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const result = await api.searchPlaces(query.trim());
        if (!cancelled) {
          setPlaces(result);
          setPlacesError('');
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          onSessionEnded();
          return;
        }
        setPlacesError(err instanceof ApiError && err.isNetwork
          ? 'The server could not be reached. Check your connection and try again.'
          : 'Places could not be loaded.');
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, placesAttempt, onSessionEnded]);

  function buildPayload(current: Draft, location: VisitPayload['location']): VisitPayload {
    const trimmed = note.trim();
    return {
      submissionId: current.submissionId,
      placeId: place!.id,
      outcome: outcome as Outcome,
      note: trimmed ? trimmed : null,
      visitedAtUtc: current.visitedAtUtc,
      location,
    };
  }

  async function submit(payload: VisitPayload) {
    setFrozen(payload); // from here on the content is fixed for retries
    setPhase('submitting');
    setStatus('Saving visit…');
    setError('');
    try {
      const saved = await api.submitVisit(payload);
      setPhase('editing');
      setDraft(null);
      setFrozen(null);
      setLocationFailure(null);
      setPlace(null);
      setOutcome('');
      setNote('');
      setStatus(`Visit saved · ${saved.placeName} · ${outcomeLabels[saved.outcome]} · ${locationStatusLabels[saved.locationStatus]}`);
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionEnded();
        return;
      }
      if (!(err instanceof ApiError) || err.isUncertain) {
        setPhase('uncertain');
        setStatus('');
        setError('We could not confirm that the visit was saved. Retry save sends the same visit and will not create a duplicate.');
        return;
      }
      // Definitive rejection: the next save starts a new submission.
      setPhase('editing');
      setDraft(null);
      setFrozen(null);
      setLocationFailure(null);
      setStatus('');
      setError(rejectionMessage(err));
      if (err.code === 'validation_failed') {
        setFieldErrors({
          place: err.fieldErrors.placeId?.[0],
          outcome: err.fieldErrors.outcome?.[0],
          note: err.fieldErrors.note?.[0],
        });
      }
      if (err.code === 'submission_conflict') onSaved();
    }
  }

  async function capture(current: Draft) {
    setPhase('capturing');
    setStatus('Getting your location…');
    setError('');
    const reading = await readLocationOnce();
    if (reading.ok) {
      await submit(buildPayload(current, {
        status: 'captured',
        latitude: reading.latitude,
        longitude: reading.longitude,
        accuracyMetres: reading.accuracyMetres,
      }));
    } else {
      setLocationFailure(reading.reason);
      setPhase('location_failed');
      setStatus('');
    }
  }

  async function startSave(event: FormEvent) {
    event.preventDefault();
    if (phase !== 'editing') return;
    const errors: typeof fieldErrors = {};
    if (!place) errors.place = 'Choose a place.';
    if (!outcome) errors.outcome = 'Choose an outcome.';
    if (note.trim().length > 500) errors.note = 'Keep the note to 500 characters.';
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setError('');
      setStatus('');
      return;
    }
    // Submission ID and device visit time are fixed when the executive starts saving.
    const current: Draft = { submissionId: newSubmissionId(), visitedAtUtc: new Date().toISOString() };
    setDraft(current);
    await capture(current);
  }

  function saveWithoutLocation() {
    if (!draft) return;
    void submit(buildPayload(draft, { status: 'unavailable', latitude: null, longitude: null, accuracyMetres: null }));
  }

  function backToEditing() {
    setDraft(null);
    setLocationFailure(null);
    setPhase('editing');
    setError('');
    setStatus('');
  }

  function discardUncertain() {
    setDraft(null);
    setFrozen(null);
    setPhase('editing');
    setError('');
    setStatus('Check My Visits below before saving this visit again.');
    onSaved();
  }

  return (
    <section className="panel" aria-labelledby="record-title">
      <h1 id="record-title">Record Visit</h1>
      <form onSubmit={startSave} noValidate>
        <fieldset className="field-group" disabled={locked} aria-describedby={fieldErrors.place ? 'place-error' : undefined}>
          <legend>Place</legend>
          {place && (
            <p className="selected-place">
              <strong>{place.name}</strong> · {placeTypeLabels[place.type]}
            </p>
          )}
          <label className="field">
            Search places
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Place name" />
          </label>
          {placesError && (
            <p className="error" role="alert">{placesError} <button type="button" className="link-button" onClick={() => setPlacesAttempt((n) => n + 1)}>Retry</button></p>
          )}
          {places === null && !placesError && <p className="hint">Loading places…</p>}
          {places?.length === 0 && (
            <p className="hint">{query.trim() ? 'No places match your search.' : 'No places are set up yet. Ask your owner to add places.'}</p>
          )}
          {places && places.length > 0 && (
            <ul className="choices" aria-label="Places">
              {places.map((p) => (
                <li key={p.id}>
                  <label className="choice">
                    <input type="radio" name="place" checked={place?.id === p.id} onChange={() => setPlace(p)} />
                    <span>
                      <strong>{p.name}</strong>
                      <span className="subline">{placeTypeLabels[p.type]}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {fieldErrors.place && <p id="place-error" className="field-error">{fieldErrors.place}</p>}
        </fieldset>

        <fieldset className="field-group" disabled={locked}>
          <legend>Outcome</legend>
          <div className="choices-inline">
            {outcomes.map((o) => (
              <label key={o} className="choice">
                <input type="radio" name="outcome" value={o} checked={outcome === o} onChange={() => setOutcome(o)} />
                <span>{outcomeLabels[o]}</span>
              </label>
            ))}
          </div>
          {fieldErrors.outcome && <p className="field-error">{fieldErrors.outcome}</p>}
        </fieldset>

        <label className="field">
          Note (optional)
          <textarea value={note} maxLength={500} rows={3} disabled={locked} onChange={(e) => setNote(e.target.value)}
            aria-invalid={!!fieldErrors.note} />
          <span className="hint">Business details only. Do not include patient information. {note.trim().length}/500</span>
          {fieldErrors.note && <span className="field-error">{fieldErrors.note}</span>}
        </label>

        <p className="hint location-notice">The phone's location is read once when you save.</p>

        {phase === 'editing' && (
          <button type="submit" className="primary-action">Save Visit</button>
        )}
        {busy && (
          <button type="button" className="primary-action" disabled>
            {phase === 'capturing' ? 'Getting location…' : 'Saving…'}
          </button>
        )}
      </form>

      {phase === 'location_failed' && locationFailure && (
        <div className="notice-box" role="alert">
          <p><strong>Location unavailable</strong></p>
          <p>{locationFailureMessages[locationFailure]}</p>
          <div className="actions">
            <button type="button" onClick={() => draft && void capture(draft)}>Retry location</button>
            <button type="button" className="secondary" onClick={saveWithoutLocation}>Save without location</button>
            <button type="button" className="link-button" onClick={backToEditing}>Back to editing</button>
          </div>
        </div>
      )}

      {phase === 'uncertain' && frozen && (
        <div className="notice-box" role="alert">
          <p>{error}</p>
          <div className="actions">
            <button type="button" onClick={() => void submit(frozen)}>Retry save</button>
            <button type="button" className="link-button" onClick={discardUncertain}>Discard and check My Visits</button>
          </div>
        </div>
      )}

      {phase !== 'uncertain' && error && <p className="error" role="alert">{error}</p>}
      <p className={status.startsWith('Visit saved') ? 'success' : 'hint'} role="status">{status}</p>
    </section>
  );
}

function MyVisits({ onSessionEnded, version, onRetry }: { onSessionEnded: () => void; version: number; onRetry: () => void }) {
  const [data, setData] = useState<MyVisitsToday | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await api.myVisitsToday();
        if (!cancelled) {
          setData(result);
          setError('');
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          onSessionEnded();
          return;
        }
        setError('My Visits could not be loaded.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [version, onSessionEnded]);

  const time = (v: VisitSummary) => data
    ? new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', timeZone: data.timeZone }).format(new Date(v.visitedAtUtc))
    : '';
  const day = data
    ? new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
      .format(new Date(`${data.businessDate}T00:00:00Z`))
    : '';

  return (
    <section className="panel" aria-labelledby="my-visits-title">
      <div className="panel-title">
        <h2 id="my-visits-title">My Visits</h2>
        {data && <span className="subline">Today · {day} · {data.timeZone}</span>}
      </div>
      {error && (
        <p className="error" role="alert">{error} <button type="button" className="link-button" onClick={onRetry}>Retry</button></p>
      )}
      {!data && !error && <p>Loading your visits…</p>}
      {data?.items.length === 0 && <p>No visits saved today.</p>}
      {data && data.items.length > 0 && (
        <ul className="rows" aria-label="Today's visits">
          {data.items.map((v) => (
            <li key={v.id} className="row">
              <span className="visit-time">{time(v)}</span>
              <div className="row-main">
                <strong>{v.placeName}</strong>
                <span className="subline">{placeTypeLabels[v.placeType]} · {outcomeLabels[v.outcome]}</span>
              </div>
              <span className={`badge ${v.locationStatus === 'captured' ? 'badge-active' : 'badge-pending_activation'}`}>
                {locationStatusLabels[v.locationStatus]}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}