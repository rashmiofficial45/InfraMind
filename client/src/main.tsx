import { savedPreferences } from './storage';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, Eye, EyeOff, X } from 'lucide-react';
import type { Account } from '../../shared/contracts';
import { ApiError, api, json } from './api';
import { ChatDrafts, clearAccountDrafts } from './chat-drafts';
import type { Theme } from './system';
import { Notice, describeError } from './ui';
import { Button } from './ui/button';
import './style.css';
import { Entrance, Privacy } from './home';
import { Home, type Appearance } from './landing';

const Workspace = lazy(() => import('./workspace'));
const FeedbackHost = lazy(() => import('./feedback-host'));
const pageNames = new Set(['overview', 'copilot', 'knowledge', 'incidents', 'playground', 'observability', 'administration', 'settings']);

function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = savedPreferences.getItem('inframind-theme');
    return saved === 'dark' || saved === 'light' ? saved : 'system';
  });
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const dark = theme === 'dark' || (theme === 'system' && systemDark);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const changed = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  useEffect(() => {
    const mode = dark ? 'dark' : 'light';
    document.documentElement.dataset.theme = mode;
    document.documentElement.style.colorScheme = mode;
    const color = dark ? '#141414' : '#ffffff';
    document.querySelectorAll('meta[name="theme-color"]').forEach(tag => {
      tag.setAttribute('content', color);
    });
    savedPreferences.setItem('inframind-theme', theme);
  }, [theme, dark]);
  return { theme, setTheme, dark };
}

function TeamSignIn({ done, initialError, dismiss }: {
  done: (account: Account) => void; initialError: string; dismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState(initialError);
  const [working, setWorking] = useState(false);
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    const modal = dialog.current!;
    const previousTitle = document.title;
    document.title = 'Sign in · InfraMind';
    modal.showModal();
    modal.querySelector('input')?.focus({ preventScroll: true });
    return () => { modal.close(); document.title = previousTitle; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (working) return;
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setWorking(true); setError('');
    try { done(await api<Account>('/auth/login', json(data))); }
    catch (error) { setError(describeError(error)); }
    finally { setWorking(false); }
  }

  return <dialog ref={dialog} className="team-sign-in" aria-labelledby="team-title" aria-describedby="team-hint"
    onCancel={event => { event.preventDefault(); if (!working) dismiss(); }}
    onClick={event => { if (event.target === event.currentTarget && !working) dismiss(); }}>
    <div className="team-content">
      <Button variant="ghost" size="icon" className="team-close" aria-label="Close sign-in" disabled={working} onClick={dismiss}><X /></Button>
      <img width="46" height="46" src="/inframind.svg" alt="" />
      <h2 id="team-title">Sign in to InfraMind</h2>
      <p id="team-hint">Use your team workspace account.</p>
      <Notice error text={error} />
      <form onSubmit={submit} aria-busy={working}>
        <label htmlFor="team-email">Email address</label>
        <input id="team-email" required name="email" type="email" autoComplete="username" placeholder="you@example.com" />
        <label htmlFor="team-password">Password</label>
        <div className="team-password">
          <input id="team-password" required name="password" type={visible ? 'text' : 'password'} maxLength={256} autoComplete="current-password" />
          <Button variant="ghost" size="icon" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>
            {visible ? <EyeOff /> : <Eye />}
          </Button>
        </div>
        <Button disabled={working} type="submit">{working ? 'Signing in…' : 'Sign in'} <ArrowRight /></Button>
      </form>
    </div>
  </dialog>;
}

function TeamEntry({ appearance, direct, done, error }: {
  appearance: Appearance; direct: boolean; done: (account: Account, question: string) => void; error: string;
}) {
  // An empty draft opens the dialog without pre-filling the Copilot composer.
  const [draft, setDraft] = useState<string | null>(direct ? '' : null);
  return <>
    <Home {...appearance} team login={question => setDraft(question ?? '')} error={draft === null ? error : ''} />
    {draft !== null && <TeamSignIn initialError={error}
      dismiss={() => direct ? location.replace('/') : setDraft(null)}
      done={account => {
        // Preserve the destination of a direct team link. Only sign-ins from the landing page need
        // a new destination.
        if (!direct) history.replaceState(null, '', draft ? '/team#copilot' : '/team');
        done(account, draft);
      }} />}
  </>;
}

function App() {
  const preferences = useTheme();
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [initialQuestion, setInitialQuestion] = useState('');
  const [error, setError] = useState('');
  const direct = location.pathname === '/team' || location.hash.startsWith('#copilot/') || pageNames.has(location.hash.slice(1));
  useEffect(() => {
    const controller = new AbortController();
    api<Account>('/auth/session', { signal: controller.signal }).then(setAccount).catch(error => {
      if (controller.signal.aborted) return;
      if (!(error instanceof ApiError && error.status === 401)) setError(describeError(error));
      setAccount(null);
    });
    return () => controller.abort();
  }, []);
  const signOut = useRef(() => {
    clearAccountDrafts();
    void import('./spaces').then(m => m.clearSpacesCache());
    setAccount(null);
    setError('');
    setInitialQuestion('');
  });
  const appearance = { dark: preferences.dark, toggle: () => preferences.setTheme(preferences.dark ? 'light' : 'dark') };
  const team = <TeamEntry appearance={appearance} direct={direct} error={error}
    done={(account, question) => { setInitialQuestion(question); setAccount(account); }} />;
  const fallback = <main className="loading" aria-busy="true"><img width="40" height="40" src="/inframind.svg" alt="InfraMind" /><span>Opening the workspace…</span></main>;
  // Render the public landing page immediately instead of blocking LCP on the session check.
  // Direct workspace URLs keep the loading gate so private routes never flash unauthenticated.
  return <>
    {account ? <ChatDrafts accountId={account._id} key={account._id}><Suspense fallback={fallback}><Workspace account={account} updateAccount={setAccount} signOut={signOut.current} preferences={preferences} initialQuestion={initialQuestion} /></Suspense></ChatDrafts>
      : direct ? (account === undefined ? fallback : team)
        : <Entrance team={team} appearance={appearance} />}
    <Suspense fallback={null}><FeedbackHost dark={preferences.dark} /></Suspense>
  </>;
}

createRoot(document.getElementById('root')!).render(location.pathname === '/privacy' ? <Privacy/> : <App />);
