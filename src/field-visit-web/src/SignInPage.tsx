import { useState, type FormEvent } from 'react';
import { api, ApiError, resetRequestToken, type Session } from './api';

export function SignInPage({ notice, onSignedIn }: { notice: string; onSignedIn: (session: Session) => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!email.trim() || !password) {
      setError('Enter your work email and password.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      resetRequestToken();
      const session = await api.signIn(email.trim(), password);
      setPassword('');
      onSignedIn(session);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_credentials') {
        setError('The email or password is not correct.');
      } else if (err instanceof ApiError && err.status === 429) {
        setError('Too many attempts. Wait a minute and try again.');
      } else if (err instanceof ApiError && err.isNetwork) {
        setError('The service is unavailable. Check your connection and try again.');
      } else {
        setError('Sign-in did not work. Try again.');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="sign-in-title">
      <h1 id="sign-in-title">Sign in</h1>
      {notice && <p className="notice" role="status">{notice}</p>}
      <form onSubmit={submit} noValidate>
        <label className="field">
          Work email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="field">
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </section>
  );
}