import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowUpRight, ChevronRight, FileText, Folders, LockKeyhole, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react';
import type { Health, SpaceRecord } from '../../shared/contracts';
import { ApiError, api, json } from './api';
import { Copilot } from './copilot';
import { SpaceDialog, type Edit } from './space-dialog';
import { SpaceFiles, useSpaceFiles } from './space-files';
import { describeError, Notice } from './ui';
import { Button } from './ui/button';
import { WorkspaceShell } from './workspace-shell';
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

export function SpacesLink({ compact, close }: { compact?: boolean; close?: () => void }) {
  return <a href="#spaces" className={compact ? 'spaces-shortcut' : ''} onClick={close} aria-label="Spaces" title="Spaces">
    <Folders size={17} /><span>Spaces</span>
  </a>;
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

function FolderArt({ name }: { name: string }) {
  const tint = [...name].reduce((sum, char) => (sum * 3 + char.charCodeAt(0)) % 5, 0);
  return <div aria-hidden="true" className={'space-folder folder-' + tint}><i/><b/></div>;
}

function Gallery({ spaces, create }: { spaces: SpaceRecord[]; create: () => void }) {
  return <>
    <div className="space-intro">
      <div><h1>My spaces</h1><p>Keep related files together. Search a space or ask Copilot to find answers with sources.</p></div>
      <Button onClick={create}><Plus/>New space</Button>
    </div>
    {spaces.length ? <div className="space-cards">
      {spaces.map(space => <a className="space-card" key={space._id} href={'#spaces/' + space._id}>
        <div className="space-row"><FolderArt name={space.name}/><ArrowUpRight size={19}/></div>
        <h2>{space.name}</h2>
        <p>{space.files} {space.files === 1 ? 'file' : 'files'} · {space.parts} indexed {space.parts === 1 ? 'passage' : 'passages'}</p>
      </a>)}
    </div> : <section className="spaces-empty">
      <FolderArt name=""/>
      <h2>Your first space</h2>
      <p>Choose a name, then drop in your PDFs, notes or guides. InfraMind indexes the text so you can search across files.</p>
      <Button variant="outline" onClick={create}><Plus/>Create a space</Button>
    </section>}
    <p className="space-private"><LockKeyhole size={14}/> Files and chats in your spaces are private to your account.</p>
  </>;
}

export function Spaces({ route: requested, accountId, variant, health, actions, footer, tools: teamTools }: SpaceProps) {
  const [spaces, setSpaces] = useState<SpaceRecord[]>();
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const [edit, setEdit] = useState<Edit>();
  const [draft, setDraft] = useState<{ id: string; query: string }>();
  const current = spaces && (requested.home ? homeSpace(spaces) : spaces.find(space => space._id === requested.id));
  const library = useSpaceFiles(!requested.chat ? current?._id : undefined);
  const route = requested.home ? { ...requested, id: current?._id } : requested;
  useEffect(() => {
    const abort = new AbortController();
    setError('');
    loadSpaces(requested.home, abort.signal).then(next => { if (!abort.signal.aborted) setSpaces(next); })
      .catch(error => { if (!abort.signal.aborted) setError(describeError(error)); });
    return () => abort.abort();
  }, [revision, requested.id, requested.chat, requested.home]);
  useEffect(() => {
    document.title = (current?.name || 'Spaces') + ' · InfraMind';
    window.scrollTo(0, 0);
    setEdit(undefined);
    if (!route.chat) setDraft(undefined);
  }, [current?.name, route.chat, route.id]);

  function shell(content: ReactNode, history?: (close: () => void) => ReactNode, tools?: ReactNode, chatTitle?: ReactNode) {
    return <WorkspaceShell accountId={accountId} variant={variant} label="Spaces sidebar" footer={footer}
      title={<>
        {route.id && <><a href={route.chat ? '#spaces/' + route.id : '#spaces'} className="space-up">
          <ArrowLeft size={16}/>{route.chat ? 'Files' : 'Spaces'}</a><ChevronRight size={14}/></>}
        {chatTitle ?? <strong>{current?.name ?? 'Spaces'}</strong>}
      </>} actions={<>{tools}{actions}</>}
      spaces={spaces ?? null} teamTools={teamTools}
      navigation={close => history ? history(close) : current && !route.chat && <nav className="space-directory" aria-label="Files in this space">
        {library.files?.length === 0 && <p className="history-info">No files yet. Upload a document to get started.</p>}
        {library.files?.map(file => <button className="sidebar-file" key={file._id} title={file.title} onClick={() => {
          close();
          requestAnimationFrame(() => {
            const row = document.getElementById('file-' + file._id);
            row?.focus({ preventScroll: true });
            row?.scrollIntoView({ block: 'center' });
          });
        }}><FileText size={17}/><span>{file.title}</span></button>)}
      </nav>}>{content}</WorkspaceShell>;
  }

  if (route.chat && current) return <Copilot key={current._id} health={health} handoff={null} active space={current} initialChatId={requested.thread}
    initialQuestion={draft?.id === current._id ? draft.query : ''}
    renderWorkspace={(history, chat, title, tools) => shell(<><h1 className="sr-only">{current.name}</h1>{chat}</>, history, tools,
      <><strong>{current.name}</strong><span className="space-chat-title"> / {title}</span></>)}/>;

  return shell(<div className="spaces-page">
    {error && <><Notice error text={error}/><Button variant="outline" onClick={() => refresh(n => n + 1)}>Retry</Button></>}
    {!spaces ? !error && <p role="status">Loading your spaces…</p>
      : !route.id ? <Gallery spaces={spaces} create={() => setEdit('new')}/>
      : !current ? <p role="alert">This space is unavailable. <a href="#spaces">View my spaces</a></p>
      : <>
        <section className="space-cover">
          <div className="space-row"><span><LockKeyhole size={14}/> Private space</span><div>
            <Button size="icon" variant="ghost" aria-label="Rename space" title="Rename space" onClick={() => setEdit('rename')}><Pencil/></Button>
            <Button size="icon" variant="ghost" aria-label="Delete space" title="Delete space" onClick={() => setEdit('remove')}><Trash2/></Button>
          </div></div>
          <div className="space-cover-title"><div><h1>{current.name}</h1>
            <p>{current.files} {current.files === 1 ? 'file' : 'files'} · {current.parts} indexed {current.parts === 1 ? 'passage' : 'passages'}</p>
          </div><Button variant="outline" asChild><a href={'#spaces/' + current._id + '/chat'}><Sparkles/>Ask Copilot</a></Button></div>
        </section>
        <SpaceFiles library={library} key={current._id} spaceId={current._id} health={health} refresh={() => refresh(n => n + 1)}
          ask={query => { setDraft({ id: current._id, query }); location.hash = 'spaces/' + current._id + '/chat'; }}/>
      </>}
    {edit && <SpaceDialog mode={edit} space={current} close={() => setEdit(undefined)} saved={id => {
      setEdit(undefined);
      refresh(n => n + 1);
      if (id && !current) setSpaces(undefined);
      location.hash = id ? 'spaces/' + id : 'spaces';
    }}/>}
  </div>);
}
