import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Ellipsis, Library, Pencil, Pin, PinOff, Plus, Search, Trash2, X } from 'lucide-react';
import type { Conversation, SpaceRecord } from '../../shared/contracts';
import { api, json } from './api';
import { publishConversationSync, subscribeSync, type ConversationSyncAction } from './cross-tab-sync';
import { Button } from './ui/button';
import { CoffeeCup } from './coffee-cup';
import { MenuRow, PopoverMenu } from './popover-menu';
import { savedPreferences } from './storage';
import { describeError, Notice } from './ui';

type Summary = Omit<Conversation, 'turns'>;
export type ChatControls = {
  currentId?: string;
  revision: number;
  disabled: boolean;
  newChat: () => void;
  onChange: (id: string, updated?: Summary) => void;
};

function ChatOptions({ chat, mode, onChange, close }: {
  chat: Summary;
  mode: 'rename' | 'delete';
  onChange: (id: string, updated?: Summary, action?: ConversationSyncAction) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(chat.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const deleting = mode === 'delete';
  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector('input')?.select();
  }, []);

  async function submit() {
    setSaving(true);
    setError('');
    try {
      const updated = await api<Summary | undefined>('/conversations/' + chat._id,
        deleting ? { method: 'DELETE' } : json({ title: title.trim() }, 'PATCH'));
      dialog.current?.close();
      onChange(chat._id, updated, deleting ? 'deleted' : 'renamed');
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
        <h2 id="chat-options-title">{deleting ? 'Delete this chat?' : 'Rename chat'}</h2>
        <Button variant="ghost" size="icon" aria-label="Close chat options" disabled={saving} onClick={() => dialog.current?.close()}><X /></Button>
      </div>
      {deleting ? <p>“{chat.title}” and all its messages will be permanently deleted.</p>
        : <label>Chat title<input required maxLength={80} value={title} onChange={event => setTitle(event.target.value)} /></label>}
      <Notice error text={error} />
      <div className="chat-options-foot">
        <Button variant="outline" disabled={saving} onClick={() => dialog.current?.close()}>Cancel</Button>
        <Button type="submit" variant={deleting ? 'danger' : 'default'}
          disabled={saving || (!deleting && (!title.trim() || title.trim() === chat.title))}>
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

function age(timestamp: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(timestamp)) / 60000));
  if (minutes < 1) return 'now';
  if (minutes < 60) return minutes + 'm';
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h';
  if (minutes < 10080) return Math.floor(minutes / 1440) + 'd';
  return new Date(timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function ChatHistory({
  accountId,
  controls,
  onOpen,
  onClose,
  spaces,
  filesHref,
  filesCurrent,
  totalFiles,
}: {
  accountId?: string;
  controls?: ChatControls;
  spaces: SpaceRecord[];
  filesHref: string;
  filesCurrent: boolean;
  totalFiles: number;
  onOpen: (chat?: Summary) => void;
  onClose: () => void;
}) {
  const { currentId, revision = 0, disabled } = controls ?? {};
  const [changes, refresh] = useState(0);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<{ chat: Summary; mode: 'rename' | 'delete' }>();
  const [pinsOpen, setPinsOpen] = useState(() => savedPreferences.getItem('inframind-pinned-chats') !== 'closed');
  const [pinningIds, setPinningIds] = useState<ReadonlySet<string>>(() => new Set());
  const [chats, setChats] = useState<Summary[]>([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const searchRef = useRef(search);
  searchRef.current = search;
  const staleRef = useRef(false);
  const errorRef = useRef(false);
  const hiddenAtRef = useRef<number | null>(null);

  async function fetchPage(query: string, offset: number, silent = false) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const seq = ++seqRef.current;
    if (!silent) setLoading(true);
    setError('');
    errorRef.current = false;
    const params = new URLSearchParams({ scope: 'all' });
    if (query) params.set('q', query);
    if (offset) params.set('offset', String(offset));
    try {
      const page = await api<Summary[]>('/conversations' + (params.size ? '?' + params : ''), { signal: controller.signal });
      if (controller.signal.aborted || seq !== seqRef.current) return;
      staleRef.current = false;
      setChats(previous => {
        if (!offset) return page;
        const seen = new Set(previous.map(item => item._id));
        return [...previous, ...page.filter(item => !seen.has(item._id))];
      });
      setMore(page.length === 50);
    } catch (err) {
      if (!controller.signal.aborted && seq === seqRef.current) {
        errorRef.current = true;
        setError(describeError(err));
      }
    } finally {
      if (!controller.signal.aborted && seq === seqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    setLoading(true);
    const timer = window.setTimeout(() => void fetchPage(search.trim(), 0), search ? 220 : 0);
    return () => { window.clearTimeout(timer); request.current?.abort(); };
  }, [search, revision, changes]);

  useEffect(() => {
    let syncTimer: number | undefined;
    const scheduleSilentRefresh = () => {
      if (syncTimer) window.clearTimeout(syncTimer);
      syncTimer = window.setTimeout(() => {
        syncTimer = undefined;
        void fetchPage(searchRef.current.trim(), 0, true);
      }, 120);
    };
    const unsubscribe = accountId ? subscribeSync(accountId, event => {
      if (event.kind !== 'conversation') return;
      if (document.visibilityState === 'hidden') {
        staleRef.current = true;
        return;
      }
      scheduleSilentRefresh();
    }) : () => {};
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAtRef.current = Date.now();
        return;
      }
      const awayMs = hiddenAtRef.current === null ? 0 : Date.now() - hiddenAtRef.current;
      hiddenAtRef.current = null;
      if (staleRef.current || errorRef.current || awayMs >= 15_000) {
        scheduleSilentRefresh();
      }
    };
    const onOnline = () => {
      if (document.visibilityState !== 'hidden' && (staleRef.current || errorRef.current)) {
        scheduleSilentRefresh();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    return () => {
      if (syncTimer) window.clearTimeout(syncTimer);
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
    };
  }, [accountId]);

  function filter(value: string) {
    if (value === search) return;
    setSearch(value);
    setMore(false);
  }

  function changed(id: string, updated?: Summary, action?: ConversationSyncAction) {
    if (accountId && action) {
      publishConversationSync(accountId, action, id, updated?.spaceId);
    }
    if (controls) controls.onChange(id, updated);
    else refresh(n => n + 1);
  }

  async function togglePin(chat: Summary) {
    if (pinningIds.has(chat._id)) return;
    setPinningIds(prev => new Set(prev).add(chat._id));
    setError('');
    try {
      const updated = await api<Summary>('/conversations/' + chat._id, json({ pinned: !chat.pinned }, 'PATCH'));
      if (updated.pinned) showPins(true);
      changed(chat._id, updated, updated.pinned ? 'pinned' : 'unpinned');
    } catch (err) {
      setError(describeError(err));
    } finally {
      setPinningIds(prev => {
        const next = new Set(prev);
        next.delete(chat._id);
        return next;
      });
    }
  }

  function showPins(open: boolean) {
    setPinsOpen(open);
    savedPreferences.setItem('inframind-pinned-chats', open ? 'open' : 'closed');
  }

  const trimmed = search.trim();
  const needle = trimmed.toLowerCase();
  const visible = trimmed ? chats.filter(item => item.title.toLowerCase().includes(needle)) : chats;

  const onlyPins = visible.length > 0 && visible.every(item => item.pinned);

  return <nav aria-label="Conversations" className="workspace-chats">
    <Button className="workspace-new-chat side-action" variant="ghost" disabled={disabled} onClick={() => { filter(''); onOpen(); }}>
      <span className="new-chat-icon" aria-hidden="true"><Plus /></span>New chat
    </Button>
    <a className="side-action" href={filesHref} aria-label="Files" onClick={onClose} aria-current={filesCurrent ? 'page' : undefined}>
      <Library />
      <span>Files</span>
      {totalFiles > 0 && <small className="side-count" aria-hidden="true">{totalFiles}</small>}
    </a>
    <div className="chat-search">
      <Search size={16} />
      <input
        id="chat-search-input"
        name="chatSearch"
        aria-label="Search chat titles"
        placeholder="Search chats"
        maxLength={80}
        value={search}
        onKeyDown={event => {
          if (event.key === 'Escape' && search) { event.preventDefault(); event.stopPropagation(); filter(''); }
        }}
        onChange={event => filter(event.target.value)}
      />
      {search && <button type="button" aria-label="Clear chat search" onClick={() => filter('')}><X size={15} /></button>}
    </div>

    <div className="chat-list" aria-busy={loading}>
      {trimmed && !visible.length && <h3>Search results</h3>}
      {visible.map((item, index) => {
        const group = section(item);
        const space = spaces.find(row => row._id === item.spaceId);
        return <div key={item._id}>
          {(!trimmed && (!index || group !== section(visible[index - 1]))) && (
            <h3>{group === 'Pinned' ? <button type="button" aria-expanded={pinsOpen} onClick={() => showPins(!pinsOpen)}>Pinned<ChevronDown size={14} aria-hidden="true"/></button> : group}</h3>
          )}
          {trimmed && !index && <h3>Search results</h3>}
          {(trimmed || !item.pinned || pinsOpen) && <div className="chat-row" data-current={currentId === item._id}>
            <button
              className="chat-link"
              title={(space?.name ?? 'Copilot') + ' · ' + item.title}
              aria-current={currentId === item._id || undefined}
              disabled={disabled}
              onClick={() => { filter(''); onOpen(item); }}
            >{item.pinned && <Pin size={14} aria-hidden="true"/>}<span>{item.title}</span></button>
            <time dateTime={item.updatedAt} title={new Date(item.updatedAt).toLocaleString()}>{age(item.updatedAt)}</time>
            <PopoverMenu label={'Options for ' + item.title} className="chat-more" disabled={disabled || pinningIds.has(item._id)}
              trigger={<Ellipsis size={16}/>}>
              <MenuRow icon={item.pinned ? <PinOff/> : <Pin/>} onClick={() => void togglePin(item)}>{item.pinned ? 'Unpin' : 'Pin'}</MenuRow>
              <MenuRow icon={<Pencil/>} onClick={() => setEditing({ chat: item, mode: 'rename' })}>Rename</MenuRow>
              <hr/>
              <MenuRow icon={<Trash2/>} danger onClick={() => setEditing({ chat: item, mode: 'delete' })}>Delete</MenuRow>
            </PopoverMenu>
          </div>}
        </div>;
      })}
      {error ? <div className="history-info" role="alert">{error} <button onClick={() => void fetchPage(trimmed, 0)}>Retry</button></div>
        : loading && !chats.length && !trimmed ? <p className="history-info">Loading chats…</p>
        : !loading && trimmed && !visible.length ? <p className="history-info">No matching chats.</p>
        : !loading && !trimmed && !more && (!visible.length || onlyPins) ? <div className="chats-empty"><CoffeeCup/><p>Chats you start<br/>will show up here.</p></div>
        : more && <Button variant="ghost" size="sm" onClick={() => void fetchPage(trimmed, chats.length)}>Load older chats</Button>}
    </div>

    {editing && <ChatOptions {...editing} onChange={changed} close={() => setEditing(undefined)} />}
  </nav>;
}
