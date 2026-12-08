import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowRight, BookOpen, ChevronRight, FlaskConical, LayoutDashboard, LifeBuoy, LockKeyhole,
  LogOut, Menu, Moon, Settings as SettingsIcon, ShieldCheck, Sparkles, Sun, X } from 'lucide-react';
import { LazyMotion, MotionConfig, domAnimation } from 'motion/react';
import type { Account, Health, Incident } from '../../shared/contracts';
import { ApiError, api, json } from './api';
import { Copilot } from './copilot';
import { Incidents, Knowledge, NetworkArt, Overview } from './operations';
import { Administration, Observability, Playground, Settings } from './system';
import type { Theme } from './system';
import { Brand, ModelPill, Notice, describeError } from './ui';
import { Button } from './ui/button';
import './style.css';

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
const navigation: { label: string; pages: Page[] }[] = [
  { label: 'WORKSPACE', pages: ['overview', 'copilot', 'knowledge', 'incidents'] },
  { label: 'ENGINEERING', pages: ['playground', 'observability'] },
  { label: 'MANAGEMENT', pages: ['administration', 'settings'] },
];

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

function SignIn({ done, initialError }: { done: (account: Account) => void; initialError: string }) {
  const [error, setError] = useState(initialError);
  const [working, setWorking] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setWorking(true); setError('');
    try { done(await api<Account>('/auth/login', json(data))); }
    catch (error) { setError(describeError(error)); }
    finally { setWorking(false); }
  }

  return <div className="sign-in"><aside className="sign-art">
    <Brand /><NetworkArt />
    <div><span className="hero-tag"><LockKeyhole size={14} /> PRIVATE WORKSPACE</span>
      <h2>Infrastructure support, grounded in evidence.</h2>
      <p>One workspace for your runbooks, incidents and self-hosted Copilot.</p></div>
  </aside>
  <main id="main" className="sign-main">
    <div className="sign-form"><div className="sign-mobile-brand"><Brand /></div><span className="stat-icon"><LockKeyhole size={20} /></span>
      <h1>Sign in to InfraMind</h1><p>Use the account configured for this workspace.</p>
      <Notice error text={error} />
      <form className="form-stack" onSubmit={submit}>
        <label>Email address<input required name="email" type="email" autoComplete="username" placeholder="you@example.com" /></label>
        <label>Password<input required name="password" type="password" maxLength={256} autoComplete="current-password" /></label>
        <Button disabled={working} type="submit">{working ? 'Signing in…' : 'Sign in'} <ArrowRight /></Button>
      </form>
    </div>
  </main></div>;
}

function Workspace({ account, updateAccount, signOut, preferences }:
  { account: Account; updateAccount: (account: Account) => void; signOut: () => void; preferences: ReturnType<typeof useTheme> }) {
  const [page, setPage] = useState(readPage);
  const [health, setHealth] = useState<Health | null>(null);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [handoff, setHandoff] = useState<{ incident: Incident; nonce: number } | null>(null);
  const [error, setError] = useState('');
  const nonce = useRef(0);
  const navToggle = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const changedPage = useRef(false);
  const selected = page === 'administration' && account.role !== 'admin' ? 'overview' : page;
  const current = pages[selected];

  useEffect(() => {
    const update = () => {
      changedPage.current = true;
      setPage(readPage());
      setMobileMenu(false);
    };
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);

  useEffect(() => {
    document.title = `${current.title} · InfraMind AI`;
    if (changedPage.current) heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [current]);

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

  return <div className="app-shell" onKeyDown={event => {
    if (event.key === 'Escape' && mobileMenu) { setMobileMenu(false); navToggle.current?.focus(); }
  }}>
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); heading.current?.focus(); }}>Skip to content</a>
    <div className="mobile-top"><Brand /><Button variant="outline" size="icon" aria-label={mobileMenu ? 'Close navigation' : 'Open navigation'}
      ref={navToggle} aria-expanded={mobileMenu} aria-controls="workspace-nav" onClick={() => setMobileMenu(!mobileMenu)}>
      {mobileMenu ? <X /> : <Menu />}</Button></div>
    <aside className={`sidebar ${mobileMenu ? 'sidebar-open' : ''}`}>
      <div className="desktop-brand"><Brand /></div>
      <nav id="workspace-nav" aria-label="Workspace navigation">
        {navigation.map(group => <div className="nav-group" key={group.label}><span>{group.label}</span>
          {group.pages.filter(id => id !== 'administration' || account.role === 'admin').map(id => {
            const { nav, icon: Icon } = pages[id];
            return <a key={id} href={'#' + id} aria-current={selected === id ? 'page' : undefined} onClick={() => setMobileMenu(false)}>
              <Icon size={17} strokeWidth={1.8} /><span>{nav}</span>{selected === id && <ChevronRight size={15} className="nav-arrow" />}</a>;
          })}</div>)}
      </nav>
      <div className="side-foot"><span className="avatar">{account.email.slice(0, 2).toUpperCase()}</span>
        <div><strong>{account.email}</strong><small>{account.role === 'admin' ? 'Administrator' : account.role}</small></div>
        <Button variant="ghost" size="icon" aria-label="Sign out" onClick={() => void logout()}><LogOut /></Button>
      </div>
    </aside>
    <main id="main-content" className="main-area">
      <div className="topbar"><span>Workspace <ChevronRight size={15} /> <strong>{current.nav}</strong></span>
        <div><ModelPill health={health} /><Button variant="outline" size="icon" aria-label={preferences.dark ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={() => preferences.setTheme(preferences.dark ? 'light' : 'dark')}>{preferences.dark ? <Sun /> : <Moon />}</Button></div></div>
      <div className="main-content">
        <header className="page-heading"><div><h1 ref={heading} tabIndex={-1}>{current.title}</h1><p>{current.detail}</p></div></header>
        <Notice error text={error} />
        {selected === 'overview' && <Overview health={health} />}
        <div hidden={selected !== 'copilot'}><Copilot health={health} handoff={handoff} active={selected === 'copilot'} /></div>
        <div hidden={selected !== 'knowledge'}><Knowledge account={account} /></div>
        {selected === 'incidents' && <Incidents account={account} handoff={openIncident} />}
        {selected === 'playground' && <Playground />}
        {selected === 'observability' && <Observability health={health} />}
        {selected === 'administration' && <Administration />}
        {selected === 'settings' && <Settings health={health} account={account} theme={preferences.theme}
          setTheme={preferences.setTheme} logout={() => void logout()} />}
      </div>
    </main>
  </div>;
}

function App() {
  const preferences = useTheme();
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [error, setError] = useState('');
  useEffect(() => {
    api<Account>('/auth/session').then(setAccount).catch(error => {
      if (!(error instanceof ApiError && error.status === 401)) setError(describeError(error));
      setAccount(null);
    });
  }, []);
  const signOut = useRef(() => { setAccount(null); setError(''); });
  return <MotionConfig reducedMotion="user"><LazyMotion strict features={domAnimation}>
    {account === undefined ? <main className="loading" aria-busy="true"><Brand /><span>Opening the workspace…</span></main>
      : account ? <Workspace account={account} updateAccount={setAccount} signOut={signOut.current} preferences={preferences} />
        : <SignIn done={setAccount} initialError={error} />}
  </LazyMotion></MotionConfig>;
}

createRoot(document.getElementById('root')!).render(<App />);
