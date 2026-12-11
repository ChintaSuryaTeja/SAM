import { useState, type FormEvent } from 'react';

export function Wordmark() {
  return <span className="wordmark">SAM<span>.</span></span>;
}

export function SignIn() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setPending(true);
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
      });
      if (response.ok) {
        window.location.replace('/');
        return;
      }
      if (response.status === 429) setError('Too many attempts. Try again in a few minutes.');
      else if (response.status === 401 || response.status === 422) setError('The email or password is incorrect.');
      else setError('Sign-in is unavailable. Try again.');
    } catch {
      setError('Could not connect. Try again.');
    }
    setPending(false);
  }

  return (
    <main className="sign-in">
      <div className="sign-in-surface">
        <Wordmark />
        <form className="sign-in-form" onSubmit={submit}>
          <h1>Sign in</h1>
          <p className="sign-in-help">Use your founder account to open the workspace.</p>
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="username" required maxLength={254} />
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required maxLength={256} />
          <button className="sign-in-submit" type="submit" disabled={pending}>
            {pending ? 'Signing in…' : 'Sign in'}
          </button>
          {error && <p className="auth-error" role="alert">{error}</p>}
        </form>
      </div>
    </main>
  );
}
