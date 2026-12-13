import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowRight, BookOpen, ChevronRight, Eye, EyeOff, FlaskConical, LayoutDashboard, LifeBuoy,
  LogOut, Moon, Settings as SettingsIcon, ShieldCheck, Sparkles, Sun, X } from 'lucide-react';
import { LazyMotion, MotionConfig, domAnimation } from 'motion/react';
import type { Account, Health, Incident } from '../../shared/contracts';
import { ApiError, api, json } from './api';
import { Spaces, SpacesLink, useSpaceRoute } from './spaces';
import { Copilot } from './copilot';
import { Incidents, Knowledge, Overview } from './operations';
import { Administration, Observability, Playground, Settings } from './system';
import type { Theme } from './system';
import { ModelPill, Notice, describeError } from './ui';
import { Button } from './ui/button';
import './style.css';
import { Entrance, Privacy } from './home';
import { Home, type Appearance } from './landing';
import { WorkspaceShell } from './workspace-shell';
import './copilot.css';

const pages = {
  overview: { nav: 'Overview', title: 'Overview', detail: 'A live view of your knowledge, incidents and AI runtime.', icon: LayoutDashboard },
  copilot: { nav: 'Copilot', title: 'IT Support Copilot', detail: 'Ask an infrastructure question and inspect the evidence behind the answer.', icon: Sparkles },
  knowledge: { nav: 'Knowledge base', title: 'Knowledge base', detail: 'Manage the documents your workspace can cite.', icon: BookOpen },
  incidents: { nav: 'Incidents', title: 'Incidents', detail: 'Track infrastructure issues and reuse past resolutions.', icon: LifeBuoy },
  playground: { nav: 'RAG playground', title: 'RAG playground', detail: 'Compare retrieval strategies and inspect ranked evidence.', icon: FlaskConical },
  observability: { nav: 'AI observability', title: 'AI observability', detail: 'Review measured runtime behavior for requests to this instance.', icon: Activity },
  administration: { nav: 'Administration', title: 'Administration', detail: 'Manage workspace membership and roles.', icon: ShieldCheck },
  settings: { nav: 'Settings', title: 'Settings', detail: 'Manage your account and workspace display preferences.', icon: SettingsIcon },
} as const;
type Page = keyof typeof pages;
function readPage(): Page {
  const hash = location.hash.slice(1);
  return Object.hasOwn(pages, hash) ? hash as Page : 'overview';
}

function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('inframind-theme');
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
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('inframind-theme', theme);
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
        if (!direct) history.replaceState(null, '', draft ? '/team#copilot' : '/team');
        done(account, draft);
      }} />}
  </>;
}

function Workspace({ account, updateAccount, signOut, preferences, initialQuestion }:
  { account: Account; updateAccount: (account: Account) => void; signOut: () => void; preferences: ReturnType<typeof useTheme>; initialQuestion: string }) {
  const route = useSpaceRoute(!!initialQuestion);
  const [page, setPage] = useState(readPage);
  const [health, setHealth] = useState<Health | null>(null);
  const [handoff, setHandoff] = useState<{ incident: Incident; nonce: number } | null>(null);
  const [error, setError] = useState('');
  const nonce = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const changedPage = useRef(false);
  const selected = page === 'administration' && account.role !== 'admin' ? 'overview' : page;
  const current = pages[selected];

  useEffect(() => {
    const update = () => {
      changedPage.current = true;
      setPage(readPage());
    };
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);

  useEffect(() => {
    if (route) return;
    document.title = `${current.title} · InfraMind AI`;
    if (changedPage.current) heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [current, route]);

  useEffect(() => {
    const controller = new AbortController();
    const check = () => Promise.all([
      api<Health>('/health', { signal: controller.signal }),
      api<Account>('/auth/session', { signal: controller.signal }),
    ]).then(([runtime, currentAccount]) => {
      setHealth(runtime);
      updateAccount(currentAccount);
    }).catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) signOut();
      else setHealth(null);
    });
    void check();
    const timer = setInterval(check, 10_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [signOut, updateAccount]);

  async function logout() {
    try { await api('/auth/logout', json({})); signOut(); }
    catch (error) { setError(describeError(error)); }
  }

  function openIncident(incident: Incident) {
    setHandoff({ incident, nonce: ++nonce.current });
    location.hash = 'copilot';
  }

  const inChat = selected === 'copilot';
  const teamTools = (Object.keys(pages) as Page[])
    .filter(id => id !== 'copilot' && (id !== 'administration' || account.role === 'admin'))
    .map(id => ({ href: '#' + id, name: pages[id].nav, icon: pages[id].icon }));

  const actions = <><ModelPill health={health} /><Button variant="outline" size="icon" aria-label={preferences.dark ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={() => preferences.setTheme(preferences.dark ? 'light' : 'dark')}>{preferences.dark ? <Sun /> : <Moon />}</Button></>;
  const footer = <div className="side-foot"><span className="avatar">{account.email.slice(0, 2).toUpperCase()}</span>
          <div><strong>{account.email}</strong><small>{account.role === 'admin' ? 'Administrator' : account.role}</small></div>
          <Button variant="ghost" size="icon" title="Sign out" aria-label="Sign out" onClick={() => void logout()}><LogOut /></Button>
        </div>;
  if (route) return <Spaces route={route} tools={teamTools} accountId={account._id} variant="team" health={health} actions={actions} footer={footer}/>;
  return <Copilot health={health} handoff={handoff} active={inChat} initialQuestion={initialQuestion}
    renderWorkspace={(history, chat, chatTitle, tools) => <>
      <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); heading.current?.focus(); }}>Skip to content</a>
      <WorkspaceShell accountId={account._id} variant="team" label="Workspace sidebar"
        title={<><span>{inChat ? 'Copilot' : 'Workspace'}</span><ChevronRight size={15} className="workspace-breadcrumb-arrow" aria-hidden="true" />{inChat ? chatTitle : <strong>{current.nav}</strong>}</>}
        actions={<><SpacesLink compact />{inChat && tools}{actions}</>}
        teamTools={teamTools} navigation={close => inChat && history(close)}
        footer={footer}>
        <div className={inChat ? 'chat-page' : 'main-content'}>
          <header className={inChat ? 'sr-only' : 'page-heading'}><div><h1 ref={heading} tabIndex={-1}>{current.title}</h1><p>{current.detail}</p></div></header>
          <Notice error text={error} />
          {selected === 'overview' && <Overview health={health} />}
          <div hidden={!inChat}>{chat}</div>
          <div hidden={selected !== 'knowledge'}><Knowledge account={account} /></div>
          {selected === 'incidents' && <Incidents account={account} handoff={openIncident} />}
          {selected === 'playground' && <Playground />}
          {selected === 'observability' && <Observability health={health} />}
          {selected === 'administration' && <Administration />}
          {selected === 'settings' && <Settings health={health} account={account} theme={preferences.theme}
            setTheme={preferences.setTheme} logout={() => void logout()} />}
        </div>
      </WorkspaceShell>
    </>} />;
}

function App() {
  const preferences = useTheme();
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [initialQuestion, setInitialQuestion] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    api<Account>('/auth/session').then(setAccount).catch(error => {
      if (!(error instanceof ApiError && error.status === 401)) setError(describeError(error));
      setAccount(null);
    });
  }, []);
  const signOut = useRef(() => { setAccount(null); setError(''); setInitialQuestion(''); });
  const appearance = { dark: preferences.dark, toggle: () => preferences.setTheme(preferences.dark ? 'light' : 'dark') };
  const direct = location.pathname === '/team' || Object.hasOwn(pages, location.hash.slice(1));
  const team = <TeamEntry appearance={appearance} direct={direct} error={error}
    done={(account, question) => { setInitialQuestion(question); setAccount(account); }} />;
  return <MotionConfig reducedMotion="user"><LazyMotion strict features={domAnimation}>
    {account === undefined ? <main className="loading" aria-busy="true"><img width="40" height="40" src="/inframind.svg" alt="InfraMind" /><span>Opening the workspace…</span></main>
      : account ? <Workspace key={account._id} account={account} updateAccount={setAccount} signOut={signOut.current} preferences={preferences} initialQuestion={initialQuestion} />
        : direct ? team : <Entrance team={team} appearance={appearance} />}
  </LazyMotion></MotionConfig>;
}

createRoot(document.getElementById('root')!).render(location.pathname === '/privacy' ? <Privacy/> : <App />);
