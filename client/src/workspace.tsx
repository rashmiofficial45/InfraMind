import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, BookOpen, ChevronRight, FlaskConical, LayoutDashboard, LifeBuoy,
  MessageSquare, Moon, Settings as SettingsIcon, ShieldCheck, Sun } from 'lucide-react';
import type { Account, Health, Incident } from '../../shared/contracts';
import { ApiError, api, json } from './api';
import { sameAccount, sameHealth, startHealthPoll } from './health-poll';
import { Spaces, useSpaceRoute } from './spaces';
import { workspaceThread } from './workspace-routes';
import { Copilot } from './copilot';
import type { Theme } from './system';
import { AccountMenu } from './account-menu';
import { ModelPill, Notice, describeError } from './ui';
import { Button } from './ui/button';
import { ShellChrome, WorkspaceShell } from './workspace-shell';
import './copilot.css';

const Operations = lazy(() => import('./operations').then(m => ({ default: m.Overview })));
const Knowledge = lazy(() => import('./operations').then(m => ({ default: m.Knowledge })));
const Incidents = lazy(() => import('./operations').then(m => ({ default: m.Incidents })));
const Playground = lazy(() => import('./system').then(m => ({ default: m.Playground })));
const Observability = lazy(() => import('./system').then(m => ({ default: m.Observability })));
const Administration = lazy(() => import('./system').then(m => ({ default: m.Administration })));
const Settings = lazy(() => import('./system').then(m => ({ default: m.Settings })));

export const pages = {
  overview: { nav: 'Overview', title: 'Overview', detail: 'A live view of your knowledge, incidents and AI runtime.', icon: LayoutDashboard },
  copilot: { nav: 'Copilot', title: 'Document Copilot', detail: 'Ask about your workspace and open a citation to check the source.', icon: MessageSquare },
  knowledge: { nav: 'Knowledge base', title: 'Knowledge base', detail: 'Manage the documents your workspace can cite.', icon: BookOpen },
  incidents: { nav: 'Incidents', title: 'Incidents', detail: 'Track infrastructure issues and reuse past resolutions.', icon: LifeBuoy },
  playground: { nav: 'RAG playground', title: 'RAG playground', detail: 'Compare retrieval strategies and inspect ranked evidence.', icon: FlaskConical },
  observability: { nav: 'AI observability', title: 'AI observability', detail: 'Review measured runtime behavior for requests to this instance.', icon: Activity },
  administration: { nav: 'Administration', title: 'Administration', detail: 'Manage workspace membership and roles.', icon: ShieldCheck },
  settings: { nav: 'Settings', title: 'Settings', detail: 'Manage your account and workspace display preferences.', icon: SettingsIcon },
} as const;
export type Page = keyof typeof pages;

function readPage(): Page {
  if (workspaceThread(location.hash)) return 'copilot';
  const hash = location.hash.slice(1);
  return Object.hasOwn(pages, hash) ? hash as Page : 'overview';
}

export default function Workspace({ account, updateAccount, signOut, preferences, initialQuestion }: {
  account: Account;
  updateAccount: (account: Account) => void;
  signOut: () => void;
  preferences: { theme: Theme; setTheme: (theme: Theme) => void; dark: boolean };
  initialQuestion: string;
}) {
  const route = useSpaceRoute(!!initialQuestion);
  const [page, setPage] = useState(readPage);
  const [health, setHealth] = useState<Health | null>(null);
  const [handoff, setHandoff] = useState<{ incident: Incident; nonce: number } | null>(null);
  const [error, setError] = useState('');
  const nonce = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const changedPage = useRef(false);
  const accountRef = useRef(account);
  accountRef.current = account;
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
    // Announce in-app navigation through the heading without taking focus away from the initial
    // sign-in or composer.
    if (changedPage.current) heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [current, route]);

  useEffect(() => {
    // Non-overlapping poll with visibility throttling, backoff on failure, and semantic equality
    // so unchanged responses never trigger root App -> Workspace -> Copilot re-renders.
    // The parent just authenticated this account on entry.
    let first = true;
    return startHealthPoll({
      intervalMs: 10_000,
      hiddenIntervalMs: 60_000,
      immediate: true,
      run: async signal => {
        // A failed health endpoint must not hide an expired session or a role change.
        const pollSignal = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
        const [healthResult, session] = await Promise.allSettled([
          api<Health>('/health', { signal: pollSignal }),
          first ? accountRef.current : api<Account>('/auth/session', { signal: pollSignal }),
        ]);
        if (signal.aborted) return;
        first = false;
        if (session.status === 'rejected') throw session.reason;
        const currentAccount = session.value;
        if (!sameAccount(accountRef.current, currentAccount)) {
          accountRef.current = currentAccount;
          updateAccount(currentAccount);
        }
        if (healthResult.status === 'rejected') throw healthResult.reason;
        const runtime = healthResult.value;
        setHealth(prev => sameHealth(prev, runtime) ? prev : runtime);
      },
      onError: error => {
        // Only an authentication failure ends the session. A transient health check failure should
        // leave the workspace open.
        if (error instanceof ApiError && error.status === 401) {
          signOut();
          return true;
        }
        setHealth(prev => prev === null ? prev : null);
        return false;
      },
    });
  }, [signOut, updateAccount]);

  async function logout() {
    try { await api('/auth/logout', json({})); signOut(); }
    catch (error) { setError(describeError(error)); }
  }

  function openIncident(incident: Incident) {
    // Opening the same incident twice is a new request each time. The nonce lets Copilot
    // distinguish a deliberate repeat from a rerender.
    setHandoff({ incident, nonce: ++nonce.current });
    location.hash = 'copilot';
  }

  const inChat = selected === 'copilot';
  const teamTools = useMemo(() => (Object.keys(pages) as Page[])
    .filter(id => id !== 'copilot' && (id !== 'administration' || account.role === 'admin'))
    .map(id => ({ href: '#' + id, name: pages[id].nav, icon: pages[id].icon })), [account.role]);

  const actions = <><ModelPill health={health} /><Button variant="outline" size="icon" aria-label={preferences.dark ? 'Switch to light theme' : 'Switch to dark theme'}
          onClick={() => preferences.setTheme(preferences.dark ? 'light' : 'dark')}>{preferences.dark ? <Sun /> : <Moon />}</Button></>;
  const role = account.role === 'admin' ? 'Administrator' : account.role;
  const footer = <AccountMenu name={account.email.split('@')[0]} plan={role[0].toUpperCase() + role.slice(1)} email={account.email}
    dark={preferences.dark} toggleTheme={() => preferences.setTheme(preferences.dark ? 'light' : 'dark')} logout={() => void logout()}/>;
  return <>
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); heading.current?.focus(); }}>Skip to content</a>
    <WorkspaceShell accountId={account._id} variant="team" label="Workspace sidebar" useSlots
      actions={actions} teamTools={teamTools} footer={footer}>
      {route ? <Spaces embedded route={route} tools={teamTools} accountId={account._id} variant="team" health={health} actions={actions} footer={footer} />
        : <Copilot accountId={account._id} health={health} handoff={handoff} active={inChat} initialChatId={workspaceThread(location.hash)} initialQuestion={initialQuestion}
          renderWorkspace={(history, chat, chatTitle, tools) => <>
            <ShellChrome
              title={<><span>{inChat ? 'Copilot' : 'Workspace'}</span><ChevronRight size={15} className="workspace-breadcrumb-arrow" aria-hidden="true" />{inChat ? chatTitle : <strong>{current.nav}</strong>}</>}
              tools={inChat ? tools : undefined}
              history={inChat ? history : undefined}
            />
            <div className={inChat ? 'chat-page' : 'main-content'}>
              <header className={inChat ? 'sr-only' : 'page-heading'}><div><h1 ref={heading} tabIndex={-1}>{current.title}</h1><p>{current.detail}</p></div></header>
              <Notice error text={error} />
              <Suspense fallback={<p className="workspace-status" role="status">Loading view…</p>}>
                {selected === 'overview' && <Operations health={health} />}
                <div hidden={!inChat}>{chat}</div>
                <div hidden={selected !== 'knowledge'}><Knowledge account={account} /></div>
                {selected === 'incidents' && <Incidents account={account} handoff={openIncident} />}
                {selected === 'playground' && <Playground />}
                {selected === 'observability' && <Observability health={health} />}
                {selected === 'administration' && <Administration />}
                {selected === 'settings' && <Settings health={health} account={account} theme={preferences.theme}
                  setTheme={preferences.setTheme} logout={() => void logout()} />}
              </Suspense>
            </div>
          </>} />}
    </WorkspaceShell>
  </>;
}
