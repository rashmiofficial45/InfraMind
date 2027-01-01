import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { Home, type Appearance } from './landing';
import './home.css';

const ClerkSession = lazy(() => import('./clerk-session'));

function hasActiveClerkHint() {
  try {
    // Only trust Clerk's cookie hint on HTTPS production origins; on loopback dev hosts,
    // cookies are shared across ports and may belong to a different local project.
    if (location.protocol !== 'https:') return false;
    return /(?:^|;\s*)__client_uat=[1-9]\d*(?:;|$)/.test(document.cookie);
  } catch { return false; }
}

export function Entrance({ appearance, team }: { appearance: Appearance; team: ReactNode }) {
  const [key, setKey] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [clerkNeeded, setClerkNeeded] = useState(() => location.pathname !== '/' || hasActiveClerkHint());
  const [autoOpenSignIn, setAutoOpenSignIn] = useState(false);
  useEffect(() => {
    api<{ publishableKey?: string }>('/sign-in', { signal: AbortSignal.timeout(10000) }).then(data => setKey(data.publishableKey || '')).catch(() => setFailed(true));
  }, []);
  // An empty key is a successful response selecting team login. A failed configuration request
  // must not silently switch authentication modes.
  if (key === '') return team;
  if (failed && ['127.0.0.1', 'localhost'].includes(location.hostname)) {
    return <Home {...appearance} error="" localPreview
      login={() => window.location.assign('https://inframind.rashmiranjanparija.in/dashboard')} />;
  }
  // The provider replaces this temporary homepage. Do not accept a demo request it would discard.
  if (!key) return <Home {...appearance} login={() => {}} loading demoPending={!failed}
    error={failed ? 'Sign-in is unavailable. Refresh to retry.' : ''}/>;
  // Defer third-party Clerk JS/UI (~755 KB decoded) and workspace code on the public landing page
  // until a visitor has an active session cookie or chooses to sign in / open Copilot.
  if (!clerkNeeded) return <Home {...appearance} error="" login={() => { setAutoOpenSignIn(true); setClerkNeeded(true); }}/>;
  return <Suspense fallback={<Home {...appearance} login={() => {}} loading demoPending error="" />}>
    <ClerkSession publishableKey={key} appearance={appearance} autoOpenSignIn={autoOpenSignIn} clearAutoOpen={() => setAutoOpenSignIn(false)} />
  </Suspense>;
}

export function Privacy() {
  return <main className="privacy">
    <a href="/">← InfraMind</a>
    <h1>InfraMind privacy notice</h1>
    <p>Updated 14 December 2026. InfraMind searches documents and provides an interactive demo. Please use sample questions and keep passwords, personal details and confidential logs out of your chats.</p>
    <h2>Signing in</h2>
    <p>Clerk manages sign-in and session cookies. When you use Google or GitHub, Clerk receives your account identifier, basic profile and email to authenticate you. The dashboard can display your first name. InfraMind associates saved conversations with a derived account identifier. Signing in does not give you access to the private team workspace.</p>
    <h2>Questions and answers</h2>
    <p>InfraMind processes questions with a self-hosted model on Oracle Cloud. The homepage demo accepts only preset questions, uses synthetic documents and does not save a conversation. Signed-in chat stores your questions, answers and citations in MongoDB so you can resume chats. Copilot chats outside a space search the sample runbooks. In Spaces, each chat searches only the files you add to that space. The app records operational metrics such as timings and outcomes. The browser temporarily holds a draft during sign-in and remembers your theme and sidebar layout.</p>
    <h2>Document-grounded answers</h2>
    <p>Choose a space to ask about its files. Open a citation to inspect the passage behind an answer. If evidence is missing, upload another source or narrow the question.</p>
    <h2>Personal spaces</h2>
    <p>InfraMind stores uploaded files, extracted text and search vectors in MongoDB for your account. Use only material you can share with this service. Removing a file removes its original and index from active storage. Saved chats are separate records and may contain excerpts. Delete those chats separately.</p>
    <h2>Retention and control</h2>
    <p>Saved chats remain until deleted. Use the menu beside a saved chat to rename, pin or delete it. Signing out leaves saved chats in place. Backup copies may remain after deletion. For account or data requests, use the support contact shown on the Google consent screen.</p>
    <h2>Authentication providers</h2>
    <p>See <a href="https://clerk.com/legal/privacy">Clerk’s privacy notice</a>, <a href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement">GitHub’s privacy statement</a> and <a href="https://policies.google.com/privacy">Google’s privacy policy</a> for their handling of sign-in information.</p>
  </main>;
}
