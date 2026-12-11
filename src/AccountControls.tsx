import { useState, type ReactNode } from 'react';
import type { Member } from './WorkspaceSession';

export type SessionProps = { member: Member; csrfToken: string };

export function AccountControls({ member, csrfToken, children }: SessionProps & { children?: ReactNode }) {
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState(false);

  async function signOut() {
    setSigningOut(true);
    setError(false);
    try {
      const response = await fetch('/api/auth/logout', {
        method: 'POST', headers: { 'X-SAM-CSRF': csrfToken },
      });
      if (!response.ok && response.status !== 401) throw new Error('Sign-out unavailable');
      const channel = new BroadcastChannel('sam:session');
      channel.postMessage('sign-out');
      channel.close();
      window.location.replace('/sign-in');
    } catch {
      setError(true);
      setSigningOut(false);
    }
  }

  return (
    <div className="account-controls">
      {children}
      <span className="member-profile" title={member.display_name}>
        <span className="member-avatar" style={{ backgroundColor: member.avatar_color }} aria-hidden="true" />
        <span>{member.display_name}</span>
      </span>
      <button className="sign-out" type="button" disabled={signingOut} onClick={signOut}>Sign out</button>
      {error && <p className="account-error" role="alert">Could not sign out. Try again.</p>}
    </div>
  );
}
