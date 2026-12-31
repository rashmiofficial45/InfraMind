import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CornerDownLeft, FolderOpen, FolderPlus, Home, Keyboard, MessageSquare, PanelLeft, Search, SquarePen, SunMoon, X } from 'lucide-react';
import type { Conversation, SpaceRecord } from '../../shared/contracts';
import { api } from './api';
import { chatHash } from './workspace-routes';
import './command-palette.css';

type PaletteItem = {
  id: string;
  group: 'Actions' | 'Spaces' | 'Chats';
  title: string;
  meta?: string;
  icon: typeof Search;
  run: () => void;
};

type CommandPaletteProps = {
  open: boolean;
  onClose: () => void;
  team: boolean;
  spaces?: SpaceRecord[] | null;
  onNewChat?: () => void;
  onCreateSpace: () => void;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
  onShowShortcuts: () => void;
};

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);
const shortcutHint = (mac: string, other: string) => (isMac ? mac : other);

export function CommandPalette({
  open, onClose, team, spaces: propSpaces, onNewChat, onCreateSpace, onToggleSidebar, onToggleTheme, onShowShortcuts,
}: CommandPaletteProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [spaces, setSpaces] = useState<SpaceRecord[]>(propSpaces ?? []);
  const [chats, setChats] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (propSpaces) setSpaces(propSpaces);
  }, [propSpaces]);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      setQuery('');
      setActiveIndex(0);
      el.showModal();
      requestAnimationFrame(() => input.current?.focus());
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open || propSpaces) return;
    const ctrl = new AbortController();
    api<SpaceRecord[]>('/spaces', { signal: ctrl.signal }).then(setSpaces).catch(() => {});
    return () => ctrl.abort();
  }, [open, propSpaces]);

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      const q = query.trim();
      const url = '/conversations?scope=all' + (q ? '&q=' + encodeURIComponent(q) : '');
      api<Conversation[]>(url, { signal: ctrl.signal })
        .then(rows => { if (!ctrl.signal.aborted) setChats(rows.slice(0, 12)); })
        .catch(() => { if (!ctrl.signal.aborted) setChats([]); })
        .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
    }, 110);
    return () => { window.clearTimeout(timer); ctrl.abort(); };
  }, [open, query]);

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase();
    const match = (s: string) => !q || s.toLowerCase().includes(q);
    const actions: PaletteItem[] = [
      ...(onNewChat ? [{
        id: 'act-new-chat', group: 'Actions' as const, title: 'New chat', meta: 'Chat', icon: SquarePen,
        run: () => onNewChat(),
      }] : [{
        id: 'act-open-chat', group: 'Actions' as const, title: team ? 'Open Copilot' : 'New chat', meta: 'Chat', icon: SquarePen,
        run: () => { location.hash = team ? 'copilot' : 'ask-files'; },
      }]),
      {
        id: 'act-new-space', group: 'Actions' as const, title: 'New space', meta: 'Folder', icon: FolderPlus,
        run: () => onCreateSpace(),
      },
      {
        id: 'act-spaces', group: 'Actions' as const, title: 'All spaces', meta: 'Files', icon: FolderOpen,
        run: () => { location.hash = 'spaces'; },
      },
      {
        id: 'act-sidebar', group: 'Actions' as const, title: 'Toggle sidebar', meta: shortcutHint('⌘B', 'Ctrl B'), icon: PanelLeft,
        run: () => onToggleSidebar(),
      },
      {
        id: 'act-theme', group: 'Actions' as const, title: 'Switch light / dark theme', meta: 'Theme', icon: SunMoon,
        run: () => onToggleTheme(),
      },
      {
        id: 'act-shortcuts', group: 'Actions' as const, title: 'Keyboard shortcuts', meta: '?', icon: Keyboard,
        run: () => onShowShortcuts(),
      },
      {
        id: 'act-home', group: 'Actions' as const, title: 'Home page', meta: '/', icon: Home,
        run: () => { location.assign('/'); },
      },
    ].filter(item => match(item.title) || match(item.meta ?? ''));

    const spaceItems: PaletteItem[] = spaces
      .filter(space => match(space.name))
      .slice(0, 8)
      .map(space => ({
        id: 'space-' + space._id,
        group: 'Spaces',
        title: space.name,
        meta: `${space.files} ${space.files === 1 ? 'file' : 'files'} · ${space.parts} passages`,
        icon: FolderOpen,
        run: () => { location.hash = 'spaces/' + space._id; },
      }));

    const chatItems: PaletteItem[] = chats.map(chat => ({
      id: 'chat-' + chat._id,
      group: 'Chats',
      title: chat.title,
      meta: chat.pinned ? 'Pinned' : (spaces.find(s => s._id === chat.spaceId)?.name ?? (team ? 'Copilot' : 'Samples')),
      icon: MessageSquare,
      run: () => { location.hash = chatHash(team, chat.spaceId, chat._id); },
    }));

    return [...actions, ...spaceItems, ...chatItems];
  }, [query, spaces, chats, team, onNewChat, onCreateSpace, onToggleSidebar, onToggleTheme, onShowShortcuts]);

  useEffect(() => {
    setActiveIndex(prev => Math.min(prev, Math.max(0, items.length - 1)));
  }, [items.length]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector(`[id="${listId}-${activeIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, listId]);

  function activate(item?: PaletteItem) {
    if (!item) return;
    onClose();
    requestAnimationFrame(() => item.run());
  }

  let lastGroup = '';
  return <dialog ref={dialog} className="cmd-palette" aria-label="Command palette"
    onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="cmd-search">
      <Search size={17} aria-hidden="true" />
      <input id="command-palette-input" name="commandQuery" ref={input} type="text"
        role="combobox" aria-expanded="true" aria-controls={listId}
        aria-activedescendant={items[activeIndex] ? `${listId}-${activeIndex}` : undefined}
        aria-label="Search commands, spaces and chats"
        placeholder="Jump to a chat, space, or command…"
        value={query}
        onChange={event => { setQuery(event.target.value); setActiveIndex(0); }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveIndex(i => items.length ? (i + 1) % items.length : 0);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex(i => items.length ? (i - 1 + items.length) % items.length : 0);
          } else if (event.key === 'Enter' && items[activeIndex]) {
            event.preventDefault();
            activate(items[activeIndex]);
          }
        }} />
      <button type="button" className="cmd-close" aria-label="Close command palette" onClick={onClose}><X size={16} /></button>
    </div>
    <div ref={listRef} id={listId} className="cmd-list" role="listbox" aria-label="Results">
      {items.length === 0 ? (!loading && <p className="cmd-empty">No matching commands, spaces or chats.</p>)
        : items.map((item, idx) => {
          const Icon = item.icon;
          const showHeading = item.group !== lastGroup;
          lastGroup = item.group;
          return <div key={item.id}>
            {showHeading && <div className="cmd-group" role="presentation">{item.group}</div>}
            <button id={`${listId}-${idx}`} type="button" role="option" aria-selected={idx === activeIndex}
              className="cmd-item"
              onPointerEnter={() => setActiveIndex(idx)}
              onClick={() => activate(item)}>
              <Icon size={16} aria-hidden="true" />
              <span className="cmd-title">{item.title}</span>
              {item.meta && <span className="cmd-meta">{item.meta}</span>}
              {idx === activeIndex && <CornerDownLeft size={14} className="cmd-enter" aria-hidden="true" />}
            </button>
          </div>;
        })}
    </div>
    <div className="cmd-foot" aria-hidden="true">
      <span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
      <span><kbd>↵</kbd> open</span>
      <span><kbd>esc</kbd> close</span>
    </div>
  </dialog>;
}

const shortcutRows = [
  ['⌘K / Ctrl K', 'Open command palette'],
  ['⌘B / Ctrl B', 'Toggle sidebar'],
  ['⌘/ / Ctrl /', 'Focus chat composer'],
  ['@', 'Tag a file in the composer'],
  ['/', 'Open composer commands'],
  ['Enter', 'Send question'],
  ['Shift + Enter', 'Insert new line'],
  ['?', 'Show keyboard shortcuts'],
  ['Esc', 'Close dialog or cancel peek'],
] as const;

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);

  return <dialog ref={dialog} className="shortcuts-dialog" aria-label="Keyboard shortcuts"
    onClose={onClose}
    onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="shortcuts-head">
      <h2>Keyboard shortcuts</h2>
      <button type="button" className="cmd-close" aria-label="Close keyboard shortcuts" onClick={onClose}><X size={16} /></button>
    </div>
    <dl className="shortcuts-list">
      {shortcutRows.map(([keys, desc]) => <div key={keys} className="shortcut-row">
        <dt><kbd>{keys}</kbd></dt>
        <dd>{desc}</dd>
      </div>)}
    </dl>
  </dialog>;
}
