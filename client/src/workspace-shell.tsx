import { savedPreferences } from './storage';
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties, ReactNode } from 'react';
import { PanelLeft, PanelLeftClose, Pin, Search, X } from 'lucide-react';
import { Button } from './ui/button';
import type { SpaceRecord } from '../../shared/contracts';
import { CommandPalette, ShortcutsDialog } from './command-palette';
import { ShellActionsContext } from './shell-actions';
import { SpaceDialog } from './space-dialog';
import { WorkspaceTabs, type WorkspaceTab } from './workspace-tabs';
import './workspace-shell.css';
import type { ChatControls } from './chat-history';

const minWidth = 232;
const defaultWidth = 264;
const widthLimit = () => Math.max(minWidth, Math.min(420, innerWidth - 480));
const clamp = (value: number) => Math.max(minWidth, Math.min(value, widthLimit()));
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);

type ShellProps = {
  label: string;
  history?: ChatControls;
  footer: ReactNode;
  title?: ReactNode;
  actions: ReactNode;
  children: ReactNode;
  variant: 'team' | 'demo';
  accountId: string;
  spaces?: SpaceRecord[] | null;
  teamTools?: WorkspaceTab[];
};

type ShellSlots = {
  titleSlot: HTMLElement | null;
  toolsSlot: HTMLElement | null;
  setHistory: (history?: ChatControls) => void;
};
const ShellSlotContext = createContext<ShellSlots | null>(null);

export function ShellChrome({ title, tools, history }: {
  title?: ReactNode;
  tools?: ReactNode;
  history?: ChatControls;
}) {
  const ctx = useContext(ShellSlotContext);
  const newChatRef = useRef<(() => void) | undefined>(history?.newChat);
  const onChangeRef = useRef<ChatControls['onChange'] | undefined>(history?.onChange);
  newChatRef.current = history?.newChat;
  onChangeRef.current = history?.onChange;

  const hasHistory = Boolean(history);
  const currentId = history?.currentId;
  const revision = history?.revision;
  const disabled = history?.disabled;

  useLayoutEffect(() => {
    if (!ctx) return;
    if (!hasHistory) {
      ctx.setHistory(undefined);
      return;
    }
    ctx.setHistory({
      currentId,
      revision: revision ?? 0,
      disabled: Boolean(disabled),
      newChat: () => newChatRef.current?.(),
      onChange: (id, updated) => onChangeRef.current?.(id, updated),
    });
  }, [ctx, hasHistory, currentId, revision, disabled]);

  if (!ctx) return null;
  return <>
    {title && ctx.titleSlot ? createPortal(title, ctx.titleSlot) : null}
    {tools && ctx.toolsSlot ? createPortal(tools, ctx.toolsSlot) : null}
  </>;
}

export function WorkspaceShell({ label, history, footer, title, actions, children, variant, accountId, spaces, teamTools, useSlots }: ShellProps & { useSlots?: boolean }) {
  const [slotHistory, setSlotHistory] = useState<ChatControls>();
  const [titleSlot, setTitleSlot] = useState<HTMLElement | null>(null);
  const [toolsSlot, setToolsSlot] = useState<HTMLElement | null>(null);
  const stableSetHistory = useCallback((next?: ChatControls) => setSlotHistory(next), []);
  const activeHistory = useSlots ? slotHistory : history;
  const slotsValue = useMemo<ShellSlots>(
    () => ({ titleSlot, toolsSlot, setHistory: stableSetHistory }),
    [titleSlot, toolsSlot, stableSetHistory],
  );
  const legacyKey = 'inframind-sidebar-' + variant;
  const key = legacyKey + '-' + accountId;
  const [pinned, setPinned] = useState(() => (savedPreferences.getItem(key) ?? savedPreferences.getItem(legacyKey)) !== 'collapsed');
  const [width, setWidth] = useState(() => clamp(Number(savedPreferences.getItem(key + '-width')) || defaultWidth));
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 720px)').matches);
  const [peek, setPeek] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [creating, setCreating] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const sidebarId = useId();
  const sidebar = useRef<HTMLElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const hideTimer = useRef<number>(undefined);
  const visible = mobile ? drawerOpen : pinned || peek;

  function cancelHide() {
    window.clearTimeout(hideTimer.current);
  }

  function hide() {
    cancelHide();
    setPeek(false);
    drawer.current?.close();
  }

  function scheduleHide() {
    cancelHide();
    hideTimer.current = window.setTimeout(() => {
      const panel = sidebar.current;
      // A dialog moves focus out of the sidebar. Keep the sidebar open so its trigger is still
      // available when the dialog returns focus.
      if (panel?.matches(':hover') || panel?.querySelector(':focus-visible, :popover-open') || document.querySelector('dialog[open]')) return;
      setPeek(false);
    }, 280);
  }

  function changePin(value: boolean) {
    hide();
    setPinned(value);
    savedPreferences.setItem(key, value ? 'expanded' : 'collapsed');
    if (!value) requestAnimationFrame(() => toggle.current?.focus({ preventScroll: true }));
  }

  function open(fromKeyboard: boolean) {
    cancelHide();
    if (mobile) {
      drawer.current?.showModal();
      setDrawerOpen(true);
    } else {
      setPeek(true);
      if (fromKeyboard) requestAnimationFrame(() => sidebar.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true }));
    }
  }

  useEffect(() => {
    const resize = () => {
      const small = matchMedia('(max-width: 720px)').matches;
      setMobile(small);
      // Dragging and hover previews belong to desktop. Crossing the breakpoint must leave only one
      // sidebar interaction active.
      if (small) { setPeek(false); setDragging(false); }
      else setDrawerOpen(false);
      setWidth(clamp(Number(savedPreferences.getItem(key + '-width')) || defaultWidth));
    };
    addEventListener('resize', resize);
    return () => { removeEventListener('resize', resize); cancelHide(); };
  }, [key]);

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      // Let active modal dialogs handle their own keys.
      if (document.querySelector('dialog[open]')) return;
      const inEditable = Boolean((event.target as HTMLElement)?.closest('textarea, input, select, [contenteditable]'));
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !event.repeat) {
        event.preventDefault();
        hide();
        setPaletteOpen(true);
        return;
      }
      if (event.key === '?' && !event.metaKey && !event.ctrlKey && !event.altKey && !inEditable) {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (event.key === 'Escape' && peek && !dragging) {
        hide();
        toggle.current?.focus({ preventScroll: true });
      }
      // Reserve the editing shortcut for focused inputs and ignore key repeats that would toggle
      // the panel back.
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'b' && !event.repeat && !inEditable) {
        event.preventDefault();
        if (mobile) open(true);
        else changePin(!pinned);
      }
    }
    function dismiss(event: PointerEvent) {
      if (peek && !dragging && !document.querySelector('dialog[open]') &&
          !sidebar.current?.contains(event.target as Node) && !toggle.current?.contains(event.target as Node)) hide();
    }
    document.addEventListener('keydown', shortcuts);
    document.addEventListener('pointerdown', dismiss);
    return () => {
      document.removeEventListener('keydown', shortcuts);
      document.removeEventListener('pointerdown', dismiss);
    };
  }, [peek, pinned, mobile, dragging, key]);

  function saveWidth(value: number) {
    const next = clamp(value);
    setWidth(next);
    savedPreferences.setItem(key + '-width', String(next));
  }

  const shellActions = {
    search: () => { hide(); setPaletteOpen(true); },
    shortcuts: () => { hide(); setShortcutsOpen(true); },
  };
  const content = <>
    <WorkspaceTabs key={key} accountId={accountId} history={activeHistory} team={variant === 'team'} spaces={spaces} teamTools={teamTools}
      close={hide} createSpace={() => setCreating(true)} controls={<>
      {mobile ? <Button variant="ghost" size="icon" aria-label="Close sidebar" onClick={hide}><X /></Button>
        : <Button variant="ghost" size="icon" aria-label={pinned ? 'Collapse sidebar' : 'Pin sidebar'}
          title={pinned ? 'Collapse sidebar (⌘/Ctrl B)' : 'Keep sidebar open (⌘/Ctrl B)'} onClick={() => changePin(!pinned)}>
          {pinned ? <PanelLeftClose /> : <Pin />}
        </Button>}
      {!mobile && !pinned && <Button variant="ghost" size="icon" title="Hide sidebar" aria-label="Hide sidebar" onClick={hide}><X /></Button>}
    </>}/>
    <ShellActionsContext value={shellActions}><div className="workspace-side-foot">{footer}</div></ShellActionsContext>
  </>;

  const shell = <div className="workspace-shell" data-pinned={pinned && !mobile} data-workspace={variant}
    data-dragging={dragging} style={{ '--sidebar-width': width + 'px' } as CSSProperties}>
    {mobile ? <dialog ref={drawer} id={sidebarId} className="workspace-drawer" aria-label={label}
      onClick={event => { if (event.target === event.currentTarget) hide(); }}
      onClose={() => setDrawerOpen(false)}>
      <div className="workspace-drawer-inner">{content}</div>
    </dialog> : <>
      {!pinned && !peek && <div className="workspace-edge" aria-hidden="true"
        onPointerEnter={event => { if (event.pointerType === 'mouse') { setPeek(true); scheduleHide(); } }} />}
      <aside ref={sidebar} id={sidebarId} className="workspace-sidebar" aria-label={label}
        data-visible={visible} inert={!visible}
        onPointerEnter={cancelHide} onPointerLeave={() => { if (!dragging && !pinned) scheduleHide(); }}
        onFocus={cancelHide} onBlur={() => { if (!pinned) scheduleHide(); }}>
        {content}
        <div className="workspace-resize" role="separator" aria-label="Sidebar width" aria-orientation="vertical"
          tabIndex={0} aria-valuemin={minWidth} aria-valuemax={widthLimit()} aria-valuenow={width}
          title="Drag to resize · Double-click to reset"
          onDoubleClick={() => saveWidth(defaultWidth)}
          onPointerDown={event => {
            if (event.button !== 0) return;
            event.preventDefault();
            cancelHide();
            event.currentTarget.setPointerCapture(event.pointerId);
            setDragging(true);
          }}
          onPointerMove={event => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) setWidth(clamp(event.clientX));
          }}
          onLostPointerCapture={() => { setDragging(false); saveWidth(width); if (!pinned) scheduleHide(); }}
          onKeyDown={event => {
            const steps: Record<string, number> = { ArrowLeft: width - 12, ArrowRight: width + 12, Home: minWidth, End: widthLimit(), Enter: defaultWidth };
            if (Object.hasOwn(steps, event.key)) { event.preventDefault(); saveWidth(steps[event.key]); }
          }} />
      </aside>
    </>}
    {creating && <SpaceDialog mode="new" close={() => setCreating(false)} saved={id => {
      setCreating(false);
      if (id) location.hash = 'spaces/' + id;
    }}/>}
    <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} team={variant === 'team'} spaces={spaces}
      onNewChat={activeHistory?.newChat}
      onCreateSpace={() => setCreating(true)}
      onToggleSidebar={() => { if (mobile) open(true); else changePin(!pinned); }}
      onToggleTheme={() => {
        document.querySelector<HTMLButtonElement>('.workspace-topbar button[aria-label*="theme" i]')?.click();
      }}
      onShowShortcuts={() => setShortcutsOpen(true)} />
    <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    <main className="workspace-main" id="main-content">
      <header className="workspace-topbar">
        <div className="workspace-location">
          {(mobile || !pinned) && <Button ref={toggle} variant="ghost" size="icon" aria-label="Open sidebar"
            title="Open sidebar" aria-expanded={visible} aria-controls={sidebarId}
            onClick={event => visible ? hide() : open(event.detail === 0)}><PanelLeft /></Button>}
          {useSlots ? <span ref={setTitleSlot} className="workspace-slot-title" /> : title}
        </div>
        <div className="workspace-actions">
          <button type="button" className="cmd-trigger" aria-label="Open command palette"
            aria-keyshortcuts="Control+k Meta+k"
            title={`Command palette (${isMac ? '⌘K' : 'Ctrl K'})`} onClick={() => setPaletteOpen(true)}>
            <Search size={14} aria-hidden="true" /><span>Search</span><kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd>
          </button>
          {useSlots && <span ref={setToolsSlot} className="workspace-slot-tools" />}
          {actions}
        </div>
      </header>
      {children}
    </main>
  </div>;
  return useSlots ? <ShellSlotContext.Provider value={slotsValue}>{shell}</ShellSlotContext.Provider> : shell;
}
