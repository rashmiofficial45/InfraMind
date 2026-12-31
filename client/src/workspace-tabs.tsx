import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, Layers, MessagesSquare, type LucideIcon } from 'lucide-react';
import type { SpaceRecord } from '../../shared/contracts';
import { api } from './api';
import { subscribeSync } from './cross-tab-sync';
import { ChatHistory, type ChatControls } from './chat-history';
import { chatHash, homeSpace, spaceRoute } from './workspace-routes';

export type WorkspaceTab = { href: string; name: string; icon: LucideIcon };
type TabProps = {
  accountId: string;
  team: boolean;
  spaces?: SpaceRecord[] | null;
  teamTools?: WorkspaceTab[];
  controls: ReactNode;
  history?: ChatControls;
  close: () => void;
  createSpace: () => void;
};

// Keep the lightweight directory cached so Files and chat links resolve immediately without
// reloading the sidebar on navigation.
function useDirectory(accountId: string, spaces: TabProps['spaces']) {
  const [rows, setRows] = useState<SpaceRecord[]>();
  const [rev, setRev] = useState(0);
  useEffect(() => {
    let stale = false;
    const refresh = () => {
      if (document.visibilityState === 'hidden') { stale = true; return; }
      setRev(n => n + 1);
    };
    const unsubscribe = subscribeSync(accountId, event => {
      if (event.kind === 'space-files') refresh();
    });
    const onVisible = () => {
      if (document.visibilityState !== 'hidden' && stale) { stale = false; setRev(n => n + 1); }
    };
    window.addEventListener('inframind:space-files-changed', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubscribe();
      window.removeEventListener('inframind:space-files-changed', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [accountId]);
  useEffect(() => {
    if (spaces !== undefined) return;
    const controller = new AbortController();
    api<SpaceRecord[]>('/spaces', { signal: controller.signal })
      .then(items => { if (!controller.signal.aborted) setRows(items); })
      .catch(() => {});
    return () => controller.abort();
  }, [spaces, rev]);
  return spaces === undefined ? rows : spaces;
}

export function WorkspaceTabs({ accountId, team, spaces, teamTools = [], controls, history, close }: TabProps) {
  const rows = useDirectory(accountId, spaces);
  const route = spaceRoute(location.hash);
  const current = route?.home && spaces !== undefined ? homeSpace(rows ?? [])?._id : route?.id;
  const targetSpace = rows?.find(item => item._id === current) ?? homeSpace(rows ?? []) ?? rows?.[0];
  const selectedTool = teamTools.find(tool => tool.href === location.hash);
  const files = targetSpace ? '#spaces/' + targetSpace._id : '#files';
  const totalFiles = rows?.reduce((sum, row) => sum + row.files, 0) ?? 0;

  return <>
    <div className="workspace-side-head">
      <a className="workspace-brand" href="/" aria-label="InfraMind home"><Layers size={21} />InfraMind</a>
      <div className="sidebar-controls">{controls}</div>
    </div>
    <div className="workspace-side-body">
      {spaces !== null && <ChatHistory
        accountId={accountId}
        controls={history}
        spaces={rows ?? []}
        filesHref={files}
        filesCurrent={Boolean(route && !route.chat && current)}
        totalFiles={totalFiles}
        onClose={close}
        onOpen={chat => {
          close();
          if (chat) location.hash = chatHash(team, chat.spaceId, chat._id);
          else if (history) history.newChat();
          else location.hash = targetSpace ? chatHash(team, targetSpace._id) : '#ask-files';
        }}
      />}
    </div>
    {team && <div className="workspace-copilot">
      <a className="side-action" href="#copilot" onClick={close} aria-current={history && spaces === undefined && !route ? 'page' : undefined}
        title="Search shared knowledge and incidents">
        <MessagesSquare /><span>Copilot</span>
      </a>
    </div>}
    {!!teamTools.length && <details className="workspace-tools" open={!!selectedTool}>
      <summary>Workspace tools<ChevronDown size={15} /></summary>
      <nav aria-label="Workspace navigation">{teamTools.map(tool =>
        <a key={tool.href} className="side-action" href={tool.href} onClick={close} aria-current={selectedTool === tool ? 'page' : undefined}>
          <tool.icon />{tool.name}
        </a>)}</nav>
    </details>}
  </>;
}
