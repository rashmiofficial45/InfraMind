import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, ChevronRight, Ellipsis, Folder, LockKeyhole, Pencil, Plus, SquarePen, Trash2 } from 'lucide-react';
import type { Health, SpaceRecord } from '../../shared/contracts';
import { ApiError, api, json } from './api';
import { publishSpaceFilesSync, subscribeSync } from './cross-tab-sync';
import type { ChatControls } from './chat-history';
import { Copilot } from './copilot';
import { SpaceDialog, type Edit } from './space-dialog';
import { SpaceFiles, useSpaceFiles } from './space-files';
import { useSpaceProgressWatcher } from './space-upload';
import { describeError, Notice } from './ui';
import { Button } from './ui/button';
import { ShellChrome, WorkspaceShell } from './workspace-shell';
import { homeSpace, spaceRoute } from './workspace-routes';
import type { WorkspaceTab } from './workspace-tabs';
import './spaces.css';

export function useSpaceRoute(draft = false) {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const update = () => setHash(location.hash);
    addEventListener('hashchange', update);
    return () => removeEventListener('hashchange', update);
  }, []);
  return spaceRoute(hash, draft);
}

async function loadSpaces(home: boolean, signal: AbortSignal) {
  const spaces = await api<SpaceRecord[]>('/spaces', { signal });
  // Only the default files view needs a folder on first use. Visiting the gallery or following a
  // stale space link should never create a space.
  if (!home || spaces.length || signal.aborted) return spaces;
  try {
    return [await api<SpaceRecord>('/spaces', { ...json({ name: 'My files' }), signal })];
  } catch (error) {
    // Two signed-in tabs may reach the first upload screen at once.
    if (!(error instanceof ApiError && error.status === 409)) throw error;
    const existing = await api<SpaceRecord[]>('/spaces', { signal });
    if (!existing.length) throw error;
    return existing;
  }
}

type SpaceProps = {
  route: NonNullable<ReturnType<typeof spaceRoute>>;
  accountId: string;
  variant: 'demo' | 'team';
  health: Health | null;
  actions: ReactNode;
  footer: ReactNode;
  tools?: WorkspaceTab[];
};

function Gallery({ spaces, create }: { spaces: SpaceRecord[]; create: () => void }) {
  return <>
    <div className="space-intro">
      <div><h1>Spaces</h1><p>Keep related files together and ask questions across them.</p></div>
      <Button onClick={create}><Plus/>New space</Button>
    </div>
    {spaces.length ? <div className="space-cards">
      {spaces.map(space => <a className="space-card" key={space._id} href={'#spaces/' + space._id}>
        <div className="space-row"><Folder size={22}/><ArrowUpRight size={19}/></div>
        <h2>{space.name}</h2>
        <p>{space.files} {space.files === 1 ? 'file' : 'files'}</p>
      </a>)}
    </div> : <section className="spaces-empty">
      <Folder size={30}/>
      <h2>Your first space</h2>
      <p>Give your space a name, then add files to start a conversation.</p>
      <Button variant="outline" onClick={create}><Plus/>Create a space</Button>
    </section>}
    <p className="space-private"><LockKeyhole size={14}/> Files and chats in your spaces are private to your account.</p>
  </>;
}

function SpaceHeading({ space, total, edit, upload }: {
  space: SpaceRecord; total: number; edit: (mode: Edit) => void; upload?: ReactNode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  function close() {
    if (menu.current) menu.current.open = false;
  }
  useEffect(() => {
    function outside(event: Event) {
      if (menu.current?.open && !menu.current.contains(event.target as Node)) close();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, []);
  function change(mode: Edit) {
    close();
    trigger.current?.focus();
    edit(mode);
  }
  return <header className="space-cover">
    <div className="space-heading">
      <div className="space-heading-line">
        <h1 dir="auto">{space.name}</h1>
        <details className="space-menu" ref={menu} onKeyDown={event => {
          if (event.key === 'Escape') { close(); trigger.current?.focus(); }
        }}>
          <summary ref={trigger} aria-label="Space options" title="Space options"><Ellipsis size={20}/></summary>
          <div>
            <button type="button" onClick={() => change('rename')}><Pencil/>Rename space</button>
            <button type="button" onClick={() => change('remove')}><Trash2/>Delete space</button>
          </div>
        </details>
      </div>
      <p><LockKeyhole size={13}/> Private <span aria-hidden="true">·</span> {total} {total === 1 ? 'file' : 'files'}</p>
    </div>
    <div className="space-actions">
      <Button variant="outline" asChild><a href={'#spaces/' + space._id + '/chat'}><SquarePen/>New chat</a></Button>
      {upload}
    </div>
  </header>;
}

const spacesCache = new Map<string, SpaceRecord[]>();

export function clearSpacesCache(accountId?: string) {
  if (accountId) spacesCache.delete(accountId);
  else spacesCache.clear();
}

export function Spaces({ route: requested, accountId, variant, health, actions, footer, tools: teamTools, embedded }: SpaceProps & { embedded?: boolean }) {
  const [spaces, setSpaces] = useState<SpaceRecord[] | undefined>(() => spacesCache.get(accountId));
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const [watcherTick, bumpWatcher] = useState(0);
  const staleDirRef = useRef(false);
  useEffect(() => {
    const sync = () => refresh(n => n + 1);
    const unsubscribe = subscribeSync(accountId, event => {
      if (event.kind !== 'space-files') return;
      if (document.visibilityState === 'hidden') { staleDirRef.current = true; return; }
      refresh(n => n + 1);
    });
    const onVisible = () => {
      if (document.visibilityState !== 'hidden' && staleDirRef.current) {
        staleDirRef.current = false;
        refresh(n => n + 1);
      }
    };
    window.addEventListener('inframind:space-files-changed', sync);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubscribe();
      window.removeEventListener('inframind:space-files-changed', sync);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [accountId]);
  const [edit, setEdit] = useState<Edit>();
  const [draft, setDraft] = useState<{ id: string; query: string; fileId?: string }>();
  const current = spaces && (requested.home ? homeSpace(spaces) : spaces.find(space => space._id === requested.id));
  const library = useSpaceFiles(current?._id, requested.chat ? 'chat' : 'files', accountId);
  const route = requested.home ? { ...requested, id: current?._id } : requested;
  const currentId = current?._id;
  const notifyDirectoryChanged = useCallback((deletedIds?: string[]) => {
    window.dispatchEvent(new CustomEvent('inframind:space-files-changed', {
      detail: { spaceId: currentId, ...(deletedIds?.length ? { deletedIds } : {}) },
    }));
    publishSpaceFilesSync(accountId, currentId);
  }, [accountId, currentId]);
  const wakeWatcher = useCallback(() => bumpWatcher(n => n + 1), []);
  // Keep polling active background ingestion jobs while the reader is in Chat view (e.g. after closing the Upload dialog).
  useSpaceProgressWatcher(currentId ? library.path : undefined, Boolean(route.chat && currentId), watcherTick, notifyDirectoryChanged);
  useEffect(() => {
    if (spaces !== undefined && revision === 0 && (!requested.home || spaces.length > 0)) return;
    const abort = new AbortController();
    setError('');
    loadSpaces(requested.home, abort.signal).then(next => {
      if (abort.signal.aborted) return;
      spacesCache.set(accountId, next);
      setSpaces(next);
    })
      .catch(error => { if (!abort.signal.aborted) setError(describeError(error)); });
    return () => abort.abort();
  }, [revision, requested.home, accountId]);
  useEffect(() => {
    document.title = (current?.name || 'Spaces') + ' · InfraMind';
    document.querySelector('.workspace-main')?.scrollTo(0, 0);
    setEdit(undefined);
    if (!route.chat) setDraft(undefined);
  }, [current?.name, route.chat, route.id]);

  function shell(content: ReactNode, history?: ChatControls, tools?: ReactNode, chatTitle?: ReactNode) {
    const breadcrumb = <>
      {route.id && <><a href={route.chat ? '#spaces/' + route.id : '#spaces'} className="space-up">
        {route.chat ? current?.name : 'Spaces'}</a><ChevronRight size={14} /></>}
      {chatTitle ?? <strong>{current?.name ?? 'Spaces'}</strong>}
    </>;
    if (embedded) return <>
      <ShellChrome title={breadcrumb} tools={tools} history={history} />
      {content}
    </>;
    return <WorkspaceShell accountId={accountId} variant={variant} label="Spaces sidebar" footer={footer}
      title={breadcrumb} actions={<>{tools}{actions}</>}
      spaces={spaces ?? null} teamTools={teamTools} history={history}>{content}</WorkspaceShell>;
  }

  if (route.chat && current) return <Copilot key={current._id} accountId={accountId} health={health} handoff={null} active
    space={{ ...current, library, refresh: notifyDirectoryChanged, onAsyncAccepted: wakeWatcher }} initialChatId={requested.thread}
    initialFileId={draft?.id === current._id ? draft.fileId : undefined}
    initialQuestion={draft?.id === current._id ? draft.query : ''}
    renderWorkspace={(history, chat, title, tools) => shell(<><h1 className="sr-only">{current.name}</h1>{chat}</>, history, tools, title)} />;

  return shell(<div className="spaces-page">
    {error && <><Notice error text={error} /><Button variant="outline" onClick={() => refresh(n => n + 1)}>Retry</Button></>}
    {!spaces ? !error && <p role="status">Loading your spaces…</p>
      : !route.id ? <Gallery spaces={spaces} create={() => setEdit('new')} />
      : !current ? <p role="alert">This space is unavailable. <a href="#spaces">View my spaces</a></p>
      : <SpaceFiles library={library} key={current._id} spaceId={current._id} health={health} refresh={notifyDirectoryChanged}
          header={upload => <SpaceHeading space={current} total={library.files?.length ?? current.files} edit={setEdit} upload={upload} />}
          ask={(query, fileId) => { setDraft({ id: current._id, query, fileId }); location.hash = 'spaces/' + current._id + '/chat'; }} />}
    {edit && <SpaceDialog mode={edit} space={current} close={() => setEdit(undefined)} saved={id => {
      setEdit(undefined);
      spacesCache.delete(accountId);
      notifyDirectoryChanged();
      if (id && !current) setSpaces(undefined);
      location.hash = id ? 'spaces/' + id : 'spaces';
    }} />}
  </div>);
}
