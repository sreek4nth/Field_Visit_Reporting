import { useEffect, useState } from 'react';
import { api, ApiError, placeTypeLabels, type Place } from './api';

/**
 * Executive landing view. P01 delivers the team's active place directory; saving a visit
 * (location, outcome, note and Save Visit) is added on this screen in P02.
 */
export function ExecutiveHome({ onSessionEnded }: { onSessionEnded: () => void }) {
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const result = await api.searchPlaces(query.trim());
        if (!cancelled) {
          setPlaces(result);
          setError('');
        }
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          onSessionEnded();
          return;
        }
        setError(err instanceof ApiError && err.isNetwork
          ? 'The server could not be reached. Check your connection and try again.'
          : 'Places could not be loaded.');
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, attempt, onSessionEnded]);

  return (
    <section className="panel" aria-labelledby="record-title">
      <h1 id="record-title">Record Visit</h1>
      <p className="hint">Find the place you are visiting. Saving a visit becomes available in the next release.</p>
      <label className="field">
        Search places
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Place name" />
      </label>
      {error && (
        <p className="error" role="alert">{error} <button type="button" className="link-button" onClick={() => setAttempt((n) => n + 1)}>Retry</button></p>
      )}
      {places === null && !error && <p>Loading places…</p>}
      {places?.length === 0 && (
        <p>{query.trim() ? 'No places match your search.' : 'No places are set up yet. Ask your owner to add places.'}</p>
      )}
      {places && places.length > 0 && (
        <ul className="rows" aria-label="Places">
          {places.map((place) => (
            <li key={place.id} className="row">
              <div className="row-main">
                <strong>{place.name}</strong>
                <span className="subline">{placeTypeLabels[place.type]}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}