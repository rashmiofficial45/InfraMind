import { useEffect, useRef, useState } from 'react';
import { Ellipsis, FolderClosed, Pin, Search, SquarePen, Trash2, X } from 'lucide-react';
import type { Conversation } from '../../shared/contracts';
import { api, json } from './api';
import { Button } from './ui/button';
import { describeError, Notice } from './ui';

type Summary = Omit<Conversation, 'turns'>;
type HistoryProps = {
  currentId?: string;
  spaceId?: string;
  revision: number;
  disabled: boolean;
  onOpen: (chat?: Summary) => void;
  onChange: (id: string, updated?: Summary) => void;
};

function ChatOptions({ chat, onChange, close }: Pick<HistoryProps, 'onChange'> & { chat: Summary; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(chat.title);
  const [pinned, setPinned] = useState(Boolean(chat.pinned));
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector('input')?.select();
  }, []);

  async function submit() {
    setSaving(true);
    setError('');
    try {
      const changes = { ...(title.trim() !== chat.title && { title: title.trim() }),
        ...(pinned !== Boolean(chat.pinned) && { pinned }) };
      const updated = await api<Summary | undefined>('/conversations/' + chat._id,
        deleting ? { method: 'DELETE' } : json(changes, 'PATCH'));
      dialog.current?.close();
      onChange(chat._id, updated);
      close();
    } catch (err) {
      setError(describeError(err));
      setSaving(false);
    }
  }

  return <dialog className="chat-options" ref={dialog} aria-labelledby="chat-options-title" onClose={close}
    onCancel={event => { if (saving) event.preventDefault(); }}>
    <form onSubmit={event => { event.preventDefault(); if (!saving) void submit(); }}>
      <div className="chat-options-head">
        <h2 id="chat-options-title">{deleting ? 'Delete this chat?' : 'Edit chat'}</h2>
        <Button variant="ghost" size="icon" aria-label="Close chat options" disabled={saving} onClick={() => dialog.current?.close()}><X /></Button>
      </div>
      {deleting ? <p>“{chat.title}” and all its messages will be permanently deleted.</p> : <>
        <label>Chat title<input required maxLength={80} value={title} onChange={event => setTitle(event.target.value)} /></label>
        <label className="chat-pin"><Pin size={16} />Pin to top<input type="checkbox" checked={pinned}
          onChange={event => setPinned(event.target.checked)} /></label>
      </>}
      <Notice error text={error} />
      <div className="chat-options-foot">
        {!deleting && <Button variant="ghost" className="chat-delete" disabled={saving}
          onClick={() => { setError(''); setDeleting(true); }}><Trash2 />Delete</Button>}
        <Button variant="outline" disabled={saving} onClick={() => deleting ? setDeleting(false) : dialog.current?.close()}>Cancel</Button>
        <Button type="submit" variant={deleting ? 'danger' : 'default'}
          disabled={saving || (!deleting && (!title.trim() || (title.trim() === chat.title && pinned === Boolean(chat.pinned))))}>
          {deleting ? 'Delete chat' : 'Save'}
        </Button>
      </div>
    </form>
  </dialog>;
}

function section(chat: Summary) {
  if (chat.pinned) return 'Pinned';
  const today = new Date();
  const date = new Date(chat.updatedAt);
  if (date.toDateString() === today.toDateString()) return 'Today';
  today.setDate(today.getDate() - 1);
  return date.toDateString() === today.toDateString() ? 'Yesterday' : 'Earlier';
}

export function ChatHistory({ spaceId, currentId, revision, disabled, onOpen, onChange }: HistoryProps) {
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Summary>();
  const [chats, setChats] = useState<Summary[]>([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);

  async function fetchPage(query: string, offset: number) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError('');
    const params = new URLSearchParams();
    if (spaceId) params.set('spaceId', spaceId);
    else params.set('scope', 'all');
    if (query) params.set('q', query);
    if (offset) params.set('offset', String(offset));
    try {
      const page = await api<Summary[]>('/conversations' + (params.size ? '?' + params : ''), { signal: controller.signal });
      if (controller.signal.aborted) return;
      setChats(previous => {
        if (!offset) return page;
        const seen = new Set(previous.map(item => item._id));
        return [...previous, ...page.filter(item => !seen.has(item._id))];
      });
      setMore(page.length === 50);
    } catch (err) {
      if (!controller.signal.aborted) setError(describeError(err));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    setLoading(true);
    const timer = window.setTimeout(() => void fetchPage(search.trim(), 0), search ? 220 : 0);
    return () => { window.clearTimeout(timer); request.current?.abort(); };
  }, [search, revision]);

  return <nav aria-label="Conversations" className="workspace-chats">
    <Button className="workspace-new-chat" variant="ghost" disabled={disabled} onClick={() => onOpen()}>
      <SquarePen />New chat
    </Button>
    <div className="chat-search"><Search size={16} />
      <input aria-label="Search chat titles" placeholder="Search chats" maxLength={80} value={search}
        onChange={event => { setSearch(event.target.value); setChats([]); setMore(false); }} />
      {search && <button type="button" aria-label="Clear search" onClick={() => setSearch('')}><X size={15} /></button>}
    </div>
    <div className="chat-list" aria-busy={loading}>
      {chats.map((item, index) => {
        const group = section(item);
        return <div key={item._id}>
          {(!index || group !== section(chats[index - 1])) && <h3>{group === 'Pinned' && <Pin size={12} />}{group}</h3>}
          <div className="chat-row" data-current={currentId === item._id}>
            <button className="chat-link" title={item.title} aria-current={currentId === item._id || undefined}
              disabled={disabled} onClick={() => onOpen(item)}>{!spaceId && item.spaceId && <FolderClosed size={14} aria-label="Space chat"/>}{item.title}</button>
            <button aria-label={'Edit chat ' + item.title} title="Rename, pin or delete" className="chat-more"
              disabled={disabled} onClick={() => setEditing(item)}><Ellipsis size={17} /></button>
          </div>
        </div>;
      })}
      {error ? <div className="history-info" role="alert">{error} <button onClick={() => void fetchPage(search.trim(), 0)}>Retry</button></div>
        : loading ? <p className="history-info">Loading chats…</p>
        : !chats.length ? <p className="history-info">{search ? 'No matching chats.' : 'Your saved chats will appear here.'}</p>
        : more && <Button variant="ghost" size="sm" onClick={() => void fetchPage(search.trim(), chats.length)}>Load older chats</Button>}
    </div>
    {editing && <ChatOptions chat={editing} onChange={onChange} close={() => setEditing(undefined)} />}
  </nav>;
}
