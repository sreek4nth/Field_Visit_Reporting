import { useState, type FormEvent } from 'react';
import { api, ApiError, resetRequestToken } from './api';
import type { Navigate } from './main';

const MIN_PASSWORD = 10;

let fragmentToken: string | null = null;

/**
 * Reads the one-time token from the link fragment once, keeps it in memory, and removes it from the
 * address bar and history. Idempotent, so React's double initialisation in development is safe.
 */
function takeTokenFromFragment(): string {
  if (fragmentToken === null) {
    fragmentToken = new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '';
    if (window.location.hash) window.history.replaceState(null, '', '/activate');
  }
  return fragmentToken;
}

type Stage = 'form' | 'activating' | 'done' | 'invalid';

export function ActivatePage({ navigate }: { navigate: Navigate }) {
  const [token] = useState(takeTokenFromFragment);
  const [stage, setStage] = useState<Stage>(token ? 'form' : 'invalid');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (stage !== 'form') return;
    if (password.length < MIN_PASSWORD) {
      setError(`Use at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setError('');
    setStage('activating');
    try {
      await api.redeem(token, password);
      resetRequestToken();
      setPassword('');
      setConfirm('');
      setStage('done');
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_activation') {
        setStage('invalid');
        return;
      }
      setStage('form');
      if (err instanceof ApiError && err.code === 'validation_failed') {
        setError(err.fieldErrors.password?.[0] ?? err.message);
      } else if (err instanceof ApiError && err.status === 429) {
        setError('Too many attempts. Wait a minute and try again.');
      } else if (err instanceof ApiError && err.isNetwork) {
        setError('The service is unavailable. Check your connection and try again.');
      } else {
        setError('Activation did not work. Try again.');
      }
    }
  }

  const signInLink = (
    <button type="button" onClick={() => navigate('/sign-in')}>Go to sign in</button>
  );

  return (
    <section className="panel" aria-labelledby="activate-title">
      <h1 id="activate-title">Activate your account</h1>
      {stage === 'invalid' && (
        <>
          <p className="error" role="alert">
            This activation link is not valid or has expired. Ask your owner for a new link.
          </p>
          {signInLink}
        </>
      )}
      {stage === 'done' && (
        <>
          <p className="success" role="status">Your account is active. Sign in with your work email and new password.</p>
          {signInLink}
        </>
      )}
      {(stage === 'form' || stage === 'activating') && (
        <form onSubmit={submit} noValidate>
          <p className="hint">Choose a password with at least {MIN_PASSWORD} characters.</p>
          <label className="field">
            New password
            <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label className="field">
            Confirm password
            <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button type="submit" disabled={stage === 'activating'}>
            {stage === 'activating' ? 'Activating…' : 'Activate account'}
          </button>
        </form>
      )}
    </section>
  );
}