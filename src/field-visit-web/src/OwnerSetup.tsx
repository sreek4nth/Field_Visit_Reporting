import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  api, ApiError, placeTypeLabels, statusLabels,
  type AdminPlace, type Executive, type PlaceType,
} from './api';

type SessionEnded = () => void;

/** Turns an API failure into a message, or ends the session when the server says it is no longer valid. */
function useFailure(onSessionEnded: SessionEnded) {
  return useCallback((error: unknown, fallback: string): string => {
    if (error instanceof ApiError) {
      if (error.status === 401) {
        onSessionEnded();
        return '';
      }
      if (error.isNetwork) return 'The server could not be reached. Check your connection and try again.';
      return error.message || fallback;
    }
    return fallback;
  }, [onSessionEnded]);
}

function fieldError(error: unknown, field: string): string | undefined {
  return error instanceof ApiError ? error.fieldErrors[field]?.[0] : undefined;
}

export function OwnerSetup({ onSessionEnded }: { onSessionEnded: SessionEnded }) {
  return (
    <>
      <h1>Team setup</h1>
      <ExecutivesSection onSessionEnded={onSessionEnded} />
      <PlacesSection onSessionEnded={onSessionEnded} />
    </>
  );
}

interface Handoff {
  name: string;
  url: string;
  expiresAtUtc: string;
}

function ExecutivesSection({ onSessionEnded }: { onSessionEnded: SessionEnded }) {
  const fail = useFailure(onSessionEnded);
  const [items, setItems] = useState<Executive[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string | undefined>>({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState('');

  const load = useCallback(async () => {
    try {
      setItems(await api.listExecutives());
      setLoadError('');
    } catch (error) {
      setLoadError(fail(error, 'Executives could not be loaded.'));
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFormError('');
    setFieldErrors({});
    try {
      const created = await api.addExecutive(name.trim(), email.trim());
      setHandoff({ name: created.displayName, url: created.activationUrl, expiresAtUtc: created.invitationExpiresAtUtc ?? '' });
      setCopied(false);
      setName('');
      setEmail('');
      await load();
    } catch (error) {
      setFieldErrors({ displayName: fieldError(error, 'displayName'), email: fieldError(error, 'email') });
      setFormError(fail(error, 'The executive could not be added.'));
    } finally {
      setBusy(false);
    }
  }

  async function reissue(executive: Executive) {
    setRowBusy(executive.id);
    setRowError('');
    try {
      const invitation = await api.reissueInvitation(executive.id);
      setHandoff({ name: executive.displayName, url: invitation.activationUrl, expiresAtUtc: invitation.invitationExpiresAtUtc });
      setCopied(false);
      await load();
    } catch (error) {
      setRowError(fail(error, 'A new link could not be created.'));
    } finally {
      setRowBusy(null);
    }
  }

  async function deactivate(executive: Executive) {
    setRowBusy(executive.id);
    setRowError('');
    try {
      await api.deactivateExecutive(executive.id);
      setConfirmingId(null);
      if (handoff?.name === executive.displayName) setHandoff(null);
      await load();
    } catch (error) {
      setRowError(fail(error, 'The executive could not be deactivated.'));
    } finally {
      setRowBusy(null);
    }
  }

  async function copyLink() {
    if (!handoff) return;
    try {
      await navigator.clipboard.writeText(handoff.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="executives-title">
      <h2 id="executives-title">Executives</h2>

      {handoff && (
        <div className="handoff" role="status">
          <p><strong>Activation link for {handoff.name}</strong></p>
          <p className="hint">
            Share this link through your team's usual channel. It works once
            {handoff.expiresAtUtc ? ` and expires ${new Date(handoff.expiresAtUtc).toLocaleString()}` : ''}.
            It will not be shown again.
          </p>
          <input className="link-box" readOnly value={handoff.url} aria-label="Activation link" onFocus={(e) => e.currentTarget.select()} />
          <div className="actions">
            <button type="button" onClick={copyLink}>{copied ? 'Copied' : 'Copy link'}</button>
            <button type="button" className="secondary" onClick={() => setHandoff(null)}>Done</button>
          </div>
        </div>
      )}

      {loadError && (
        <p className="error" role="alert">{loadError} <button type="button" className="link-button" onClick={() => void load()}>Retry</button></p>
      )}
      {items === null && !loadError && <p>Loading executives…</p>}
      {items?.length === 0 && <p>No executives yet. Add the first one below.</p>}
      {rowError && <p className="error" role="alert">{rowError}</p>}

      {items && items.length > 0 && (
        <ul className="rows">
          {items.map((executive) => (
            <li key={executive.id} className="row">
              <div className="row-main">
                <strong>{executive.displayName}</strong>
                                <span className="subline">{executive.email}</span>
              </div>
              <span className={`badge badge-${executive.status}`}>{statusLabels[executive.status]}</span>
              {executive.status !== 'inactive' && confirmingId !== executive.id && (
                <div className="actions">
                                    {(executive.status === 'pending_activation' || executive.needsNewLink) && (
                    <button type="button" className="secondary" disabled={rowBusy === executive.id} onClick={() => void reissue(executive)}>
                      New activation link
                    </button>
                  )}
                  <button type="button" className="secondary danger" disabled={rowBusy === executive.id} onClick={() => setConfirmingId(executive.id)}>
                    Deactivate
                  </button>
                </div>
              )}
              {confirmingId === executive.id && (
                <div className="confirm" role="group" aria-label={`Confirm deactivation of ${executive.displayName}`}>
                  <p>
                    Deactivate {executive.displayName}? They lose access immediately, including on devices
                    where they are signed in. Their previous visits stay in reports.
                  </p>
                  <div className="actions">
                    <button type="button" className="danger" disabled={rowBusy === executive.id} onClick={() => void deactivate(executive)}>
                      {rowBusy === executive.id ? 'Deactivating…' : 'Deactivate'}
                    </button>
                    <button type="button" className="secondary" onClick={() => setConfirmingId(null)}>Cancel</button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <form className="subform" onSubmit={add} noValidate>
        <h3>Add an executive</h3>
        <label className="field">
          Name
          <input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} aria-invalid={!!fieldErrors.displayName} />
          {fieldErrors.displayName && <span className="field-error">{fieldErrors.displayName}</span>}
        </label>
        <label className="field">
          Work email
          <input type="email" value={email} maxLength={254} onChange={(e) => setEmail(e.target.value)} aria-invalid={!!fieldErrors.email} />
          {fieldErrors.email && <span className="field-error">{fieldErrors.email}</span>}
        </label>
        {formError && <p className="error" role="alert">{formError}</p>}
        <button type="submit" disabled={busy}>{busy ? 'Adding…' : 'Add executive'}</button>
      </form>
    </section>
  );
}

const placeTypes = Object.keys(placeTypeLabels) as PlaceType[];

function PlacesSection({ onSessionEnded }: { onSessionEnded: SessionEnded }) {
  const fail = useFailure(onSessionEnded);
  const [items, setItems] = useState<AdminPlace[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState('');
  const [type, setType] = useState<PlaceType>('office');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const [editing, setEditing] = useState<{ id: string; name: string; type: PlaceType } | null>(null);
  const [editError, setEditError] = useState('');
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [rowError, setRowError] = useState('');

  const load = useCallback(async () => {
    try {
      setItems(await api.listAdminPlaces());
      setLoadError('');
    } catch (error) {
      setLoadError(fail(error, 'Places could not be loaded.'));
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setFormError('');
    setNameError(undefined);
    try {
      await api.addPlace(name.trim(), type);
      setName('');
      await load();
    } catch (error) {
      setNameError(fieldError(error, 'name'));
      setFormError(fail(error, 'The place could not be added.'));
    } finally {
      setBusy(false);
    }
  }

  async function saveEdit(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    setRowBusy(editing.id);
    setEditError('');
    try {
      await api.updatePlace(editing.id, editing.name.trim(), editing.type);
      setEditing(null);
      await load();
    } catch (error) {
      setEditError(fieldError(error, 'name') ?? fail(error, 'The place could not be saved.'));
    } finally {
      setRowBusy(null);
    }
  }

  async function deactivate(place: AdminPlace) {
    setRowBusy(place.id);
    setRowError('');
    try {
      await api.deactivatePlace(place.id);
      await load();
    } catch (error) {
      setRowError(fail(error, 'The place could not be deactivated.'));
    } finally {
      setRowBusy(null);
    }
  }

  return (
    <section className="panel" aria-labelledby="places-title">
      <h2 id="places-title">Places</h2>
      {loadError && (
        <p className="error" role="alert">{loadError} <button type="button" className="link-button" onClick={() => void load()}>Retry</button></p>
      )}
      {items === null && !loadError && <p>Loading places…</p>}
      {items?.length === 0 && <p>No places yet. Add offices, clinics and medical stores below.</p>}
      {rowError && <p className="error" role="alert">{rowError}</p>}

      {items && items.length > 0 && (
        <ul className="rows">
          {items.map((place) => (
            <li key={place.id} className="row">
              {editing?.id === place.id ? (
                <form className="edit-form" onSubmit={saveEdit} noValidate>
                  <label className="field">
                    Place name
                    <input value={editing.name} maxLength={120} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                  </label>
                  <label className="field">
                    Place type
                    <select value={editing.type} onChange={(e) => setEditing({ ...editing, type: e.target.value as PlaceType })}>
                      {placeTypes.map((t) => <option key={t} value={t}>{placeTypeLabels[t]}</option>)}
                    </select>
                  </label>
                  {editError && <p className="error" role="alert">{editError}</p>}
                  <div className="actions">
                    <button type="submit" disabled={rowBusy === place.id}>Save</button>
                    <button type="button" className="secondary" onClick={() => { setEditing(null); setEditError(''); }}>Cancel</button>
                  </div>
                </form>
              ) : (
                <>
                  <div className="row-main">
                    <strong>{place.name}</strong>
                    <span className="subline">{placeTypeLabels[place.type]}</span>
                  </div>
                  <span className={`badge ${place.isActive ? 'badge-active' : 'badge-inactive'}`}>
                    {place.isActive ? 'Active' : 'Inactive'}
                  </span>
                  <div className="actions">
                    <button type="button" className="secondary" onClick={() => { setEditing({ id: place.id, name: place.name, type: place.type }); setEditError(''); }}>
                      Edit
                    </button>
                    {place.isActive && (
                      <button type="button" className="secondary danger" disabled={rowBusy === place.id} onClick={() => void deactivate(place)}>
                        Deactivate
                      </button>
                    )}
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      <form className="subform" onSubmit={add} noValidate>
        <h3>Add a place</h3>
        <label className="field">
          Place name
          <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} aria-invalid={!!nameError} />
          {nameError && <span className="field-error">{nameError}</span>}
        </label>
        <label className="field">
          Place type
          <select value={type} onChange={(e) => setType(e.target.value as PlaceType)}>
            {placeTypes.map((t) => <option key={t} value={t}>{placeTypeLabels[t]}</option>)}
          </select>
        </label>
        {formError && <p className="error" role="alert">{formError}</p>}
        <button type="submit" disabled={busy}>{busy ? 'Adding…' : 'Add place'}</button>
      </form>
    </section>
  );
}