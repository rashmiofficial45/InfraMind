import { drafts } from './storage';
import { useEffect, useState } from 'react';
import { ChevronRight, Moon, Sun } from 'lucide-react';
import { ClerkProvider, useAuth, useClerk, useUser } from '@clerk/react';
import { api, installBearer } from './api';
import { sameHealth, startHealthPoll } from './health-poll';
import { Spaces, useSpaceRoute } from './spaces';
import { workspaceThread } from './workspace-routes';
import { ChatDrafts, clearAccountDrafts } from './chat-drafts';
import { Copilot } from './copilot';
import { Home, draftKey, type Appearance } from './landing';
import type { Account, Health } from '../../shared/contracts';
import { AccountMenu } from './account-menu';
import { ModelPill } from './ui';
import { Button } from './ui/button';
import { ShellChrome, WorkspaceShell } from './workspace-shell';
import './copilot.css';

function Visitor({ dark, toggle, autoOpenSignIn, clearAutoOpen }: Appearance & { autoOpenSignIn?: boolean; clearAutoOpen?: () => void }) {
  const { isLoaded, isSignedIn, user } = useUser();
  const { openSignIn, openUserProfile, signOut } = useClerk();
  const { getToken } = useAuth();
  const [error, setError] = useState('');
  const [health, setHealth] = useState<Health | null>(null);
  const [id, setId] = useState('');
  const [attempt, retry] = useState(0);
  const [draft] = useState(() => drafts.getItem(draftKey) || '');
  const route = useSpaceRoute(!!draft);
  const destination = '/dashboard' + (route || location.hash === '#chat' || workspaceThread(location.hash) ? location.hash : '');
  const home = location.pathname === '/';
  useEffect(() => {
    if (!autoOpenSignIn || !isLoaded) return;
    if (isSignedIn) {
      clearAutoOpen?.();
      if (home) location.assign(destination);
      return;
    }
    clearAutoOpen?.();
    openSignIn({ forceRedirectUrl: destination, signUpForceRedirectUrl: destination });
  }, [autoOpenSignIn, isLoaded, isSignedIn, home, destination, openSignIn, clearAutoOpen]);
  useEffect(() => {
    if (home || !isSignedIn) { setId(''); return; }
    const controller = new AbortController();
    const clear = installBearer(getToken);
    const opts = { signal: controller.signal };
    setError('');
    Promise.all([api<Account>('/auth/session', opts), api<Health>('/health', opts)]).then(([account, health]) => {
      if (controller.signal.aborted) return;
      if (account.role !== 'guest') throw new Error();
      // Keep the tab’s draft available for retries until both checks succeed. The dashboard can
      // now use the copy captured on mount.
      drafts.setItem(draftKey, null);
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
    return startHealthPoll({
      intervalMs: 15_000,
      hiddenIntervalMs: 60_000,
      immediate: false,
      run: async signal => {
        const runtime = await api<Health>('/health', { signal });
        if (!signal.aborted) setHealth(prev => sameHealth(prev, runtime) ? prev : runtime);
      },
    });
  }, [id, health?.embeddingReady]);
  if (home && isSignedIn) return <Home dark={dark} toggle={toggle} signedIn error="" login={() => location.assign('/dashboard')}/>;
  if (!isSignedIn) return <Home dark={dark} toggle={toggle} loading={home ? false : !isLoaded} error=""
    login={() => {
      if (isLoaded) openSignIn({ forceRedirectUrl: destination, signUpForceRedirectUrl: destination });
      else location.assign(destination);
    }}/>;
  const actions = <><ModelPill health={health} /><Button variant="ghost" size="icon" onClick={toggle}
    aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}>{dark ? <Sun /> : <Moon />}</Button></>;
  const name = user.fullName || user.firstName || 'Personal account';
  const footer = <AccountMenu name={name} plan="Personal" email={user.primaryEmailAddress?.emailAddress} dark={dark} toggleTheme={toggle}
    manage={() => openUserProfile()} logout={() => { clearAccountDrafts(id || user.id); void signOut({ redirectUrl: '/' }); }}/>;
  // The provider can switch accounts before the API session check finishes. Keep the previous
  // workspace unmounted during that gap.
  if (error || id !== user.id) return <WorkspaceShell accountId={user.id} variant="demo" label="Copilot sidebar" title={<strong>Copilot</strong>}
    actions={actions} footer={footer} spaces={null}>
    {error ? <div className="workspace-status" role="alert">{error} <Button onClick={() => retry(n => n + 1)}>Retry</Button></div>
      : <p className="workspace-status" role="status">Opening your dashboard…</p>}
  </WorkspaceShell>;
  return <ChatDrafts accountId={id} key={id}>
    <WorkspaceShell accountId={user.id} variant="demo" label="Copilot sidebar" useSlots actions={actions} footer={footer}>
      {route ? <Spaces embedded route={route} accountId={id} variant="demo" health={health} actions={actions} footer={footer} />
        : <Copilot accountId={id} health={health} handoff={null} active initialChatId={workspaceThread(location.hash)} initialQuestion={draft} visitor
          renderWorkspace={(navigation, chat, header, tools) => <>
            <ShellChrome
              title={<><span>Copilot</span><ChevronRight size={14} className="workspace-breadcrumb-arrow" />{header}</>}
              tools={tools}
              history={navigation}
            />
            <h1 className="sr-only">Document Copilot</h1>
            {chat}
          </>} />}
    </WorkspaceShell>
  </ChatDrafts>;
}

export default function ClerkSession({ publishableKey, appearance, autoOpenSignIn, clearAutoOpen }: {
  publishableKey: string;
  appearance: Appearance;
  autoOpenSignIn: boolean;
  clearAutoOpen: () => void;
}) {
  return <ClerkProvider publishableKey={publishableKey} telemetry={false} afterSignOutUrl="/" signInFallbackRedirectUrl="/dashboard" signUpFallbackRedirectUrl="/dashboard">
    <Visitor {...appearance} autoOpenSignIn={autoOpenSignIn} clearAutoOpen={clearAutoOpen}/>
  </ClerkProvider>;
}
