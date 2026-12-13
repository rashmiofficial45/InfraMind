import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight, LogOut, Moon, Sun } from 'lucide-react';
import { ClerkProvider, useAuth, useClerk, useUser } from '@clerk/react';
import { api, installBearer } from './api';
import { Spaces, SpacesLink, useSpaceRoute } from './spaces';
import { Copilot } from './copilot';
import { Home, draftKey, type Appearance } from './landing';
import type { Account, Health } from '../../shared/contracts';
import { ModelPill } from './ui';
import { Button } from './ui/button';
import { WorkspaceShell } from './workspace-shell';
import './home.css';

function Visitor({ dark, toggle }: Appearance) {
  const { isLoaded, isSignedIn, user } = useUser();
  const { openSignIn, signOut } = useClerk();
  const { getToken } = useAuth();
  const [error, setError] = useState('');
  const [health, setHealth] = useState<Health | null>(null);
  const [id, setId] = useState('');
  const [attempt, retry] = useState(0);
  const [draft] = useState(() => sessionStorage.getItem(draftKey) || '');
  const route = useSpaceRoute(!!draft);
  const destination = '/dashboard' + (route || location.hash === '#chat' ? location.hash : '');
  const home = location.pathname === '/';
  useEffect(() => {
    if (home || !isSignedIn) { setId(''); return; }
    const controller = new AbortController();
    const clear = installBearer(getToken);
    const opts = { signal: controller.signal };
    setError('');
    Promise.all([api<Account>('/auth/session', opts), api<Health>('/health', opts)]).then(([account, health]) => {
      if (controller.signal.aborted) return;
      if (account.role !== 'guest') throw new Error();
      sessionStorage.removeItem(draftKey);
      setId(user.id);
      setHealth(health);
      document.title = 'Copilot · InfraMind';
    }).catch(() => {
      if (!controller.signal.aborted) setError('Could not open your dashboard. Please retry.');
    });
    return () => { controller.abort(); clear(); };
  }, [home, user?.id, isSignedIn, getToken, attempt]);
  useEffect(() => {
    if (!home && id && !route) document.title = 'Copilot · InfraMind';
  }, [home, id, route]);
  useEffect(() => {
    if (!id || health?.embeddingReady) return;
    const abort = new AbortController();
    const timer = window.setInterval(() => {
      void api<Health>('/health', { signal: abort.signal }).then(setHealth).catch(() => {});
    }, 15000);
    return () => { clearInterval(timer); abort.abort(); };
  }, [id, health?.embeddingReady]);
  if (home && isSignedIn) return <Home dark={dark} toggle={toggle} signedIn error="" login={() => location.assign('/dashboard')}/>;
  if (!isSignedIn) return <Home dark={dark} toggle={toggle} loading={!isLoaded} error=""
    login={() => openSignIn({ forceRedirectUrl: destination, signUpForceRedirectUrl: destination })}/>;
  const actions = <><ModelPill health={health} /><Button variant="ghost" size="icon" onClick={toggle}
    aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}>{dark ? <Sun /> : <Moon />}</Button></>;
  const name = user.fullName || user.firstName || 'Personal account';
  const footer = <div className="side-foot">
    <span className="avatar">{name.slice(0, 1).toUpperCase()}</span>
    <div><strong>{name}</strong><small>Personal workspace</small></div>
    <Button variant="ghost" size="icon" aria-label="Sign out" title="Sign out"
    onClick={() => void signOut({ redirectUrl: '/' })}><LogOut /></Button>
  </div>;
  if (error || id !== user.id) return <WorkspaceShell accountId={user.id} variant="demo" label="Copilot sidebar" title={<strong>Copilot</strong>}
    actions={actions} footer={footer} spaces={null} navigation={() => null}>
    {error ? <div className="workspace-status" role="alert">{error} <Button onClick={() => retry(n => n + 1)}>Retry</Button></div>
      : <p className="workspace-status" role="status">Opening your dashboard…</p>}
  </WorkspaceShell>;
  if (route) return <Spaces key={id} route={route} accountId={id} variant="demo" health={health} actions={actions} footer={footer}/>;
  return <Copilot key={id} health={health} handoff={null} active initialQuestion={draft} visitor
    renderWorkspace={(navigation, chat, header, tools) => <WorkspaceShell accountId={user.id} variant="demo" label="Copilot sidebar"
      title={<><span>Copilot</span><ChevronRight size={14} className="workspace-breadcrumb-arrow" />{header}</>}
      actions={<><SpacesLink compact />{tools}{actions}</>} footer={footer}
      navigation={navigation}>
      <h1 className="sr-only">Infrastructure Copilot</h1>
      {chat}
    </WorkspaceShell>} />;
}

export function Entrance({ appearance, team }: { appearance: Appearance; team: ReactNode }) {
  const [key, setKey] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    api<{ publishableKey?: string }>('/sign-in').then(data => setKey(data.publishableKey || '')).catch(() => setFailed(true));
  }, []);
  if (key === '') return team;
  if (!key) return <Home {...appearance} login={() => {}} loading
    error={failed ? 'Sign-in is unavailable. Refresh to retry.' : ''}/>;
  return <ClerkProvider publishableKey={key} telemetry={false} afterSignOutUrl="/" signInFallbackRedirectUrl="/dashboard" signUpFallbackRedirectUrl="/dashboard">
    <Visitor {...appearance}/>
  </ClerkProvider>;
}

export function Privacy() {
  return <main className="privacy">
    <a href="/">← InfraMind</a>
    <h1>InfraMind privacy notice</h1>
    <p>Updated 13 December 2026. InfraMind is an infrastructure troubleshooting demo. Please use sample questions and keep passwords, personal details and confidential logs out of your chats.</p>
    <h2>Signing in</h2>
    <p>Clerk manages sign-in and session cookies. When you use Google or GitHub, Clerk receives your account identifier, basic profile and email to authenticate you. The dashboard can display your first name. InfraMind associates saved conversations with a derived account identifier. Signing in does not give you access to the private team workspace.</p>
    <h2>Questions and answers</h2>
    <p>InfraMind processes questions with a self-hosted model on Oracle Cloud. The homepage demo accepts only preset questions, uses synthetic documents and does not save a conversation. Signed-in chat stores your questions, answers and citations in MongoDB so you can resume chats. Default personal chats search the sample runbooks. In Spaces, each chat searches only the files you add to that space. The app records operational metrics such as timings and outcomes. The browser temporarily holds a draft during sign-in and remembers your theme and sidebar layout.</p>
    <h2>Optional online tools</h2>
    <p>Private search is the default. If you choose an online source, InfraMind can send your current question to Wikipedia or the configured search provider, or the place name to Open-Meteo. Auto uses a public lookup when local evidence is insufficient. If you explicitly add “; web:” or “; location:” in Auto, it also sends the following public clause independently. InfraMind does not attach your files, chat history, incident details, account identity or GPS position. Keep private data out of public queries. In signed-in chat, the tool name, query and links are saved with the answer. Opening a Google search or map link takes you to that external site.</p>
    <h2>Personal spaces</h2>
    <p>InfraMind stores uploaded files, extracted text and search vectors in MongoDB for your account. Use only material you can share with this service. Removing a file removes its original and index from active storage. Saved chats are separate records and may contain excerpts. Delete those chats separately.</p>
    <h2>Retention and control</h2>
    <p>Saved chats remain until deleted. Use the menu beside a saved chat to rename, pin or delete it. Signing out leaves saved chats in place. Backup copies may remain after deletion. For account or data requests, use the support contact shown on the Google consent screen.</p>
    <h2>Authentication providers</h2>
    <p>See <a href="https://clerk.com/legal/privacy">Clerk’s privacy notice</a>, <a href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement">GitHub’s privacy statement</a> and <a href="https://policies.google.com/privacy">Google’s privacy policy</a> for their handling of sign-in information.</p>
  </main>;
}
