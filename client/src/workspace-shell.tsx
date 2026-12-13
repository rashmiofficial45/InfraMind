import { useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { PanelLeft, PanelLeftClose, Pin, X } from 'lucide-react';
import { Button } from './ui/button';
import type { SpaceRecord } from '../../shared/contracts';
import { SpaceDialog } from './space-dialog';
import { WorkspaceTabs, type WorkspaceTab } from './workspace-tabs';
import './workspace-shell.css';
import './glass-sidebar.css';

const minWidth = 232;
const defaultWidth = 276;
const widthLimit = () => Math.max(minWidth, Math.min(420, innerWidth - 480));
const clamp = (value: number) => Math.max(minWidth, Math.min(value, widthLimit()));

type ShellProps = {
  label: string;
  navigation: (close: () => void) => ReactNode;
  footer: ReactNode;
  title: ReactNode;
  actions: ReactNode;
  children: ReactNode;
  variant: 'team' | 'demo';
  accountId: string;
  spaces?: SpaceRecord[] | null;
  teamTools?: WorkspaceTab[];
};

export function WorkspaceShell({ label, navigation, footer, title, actions, children, variant, accountId, spaces, teamTools }: ShellProps) {
  const legacyKey = 'inframind-sidebar-' + variant;
  const key = legacyKey + '-' + accountId;
  const [pinned, setPinned] = useState(() => (localStorage.getItem(key) ?? localStorage.getItem(legacyKey)) !== 'collapsed');
  const [width, setWidth] = useState(() => clamp(Number(localStorage.getItem(key + '-width')) || defaultWidth));
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 720px)').matches);
  const [peek, setPeek] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [creating, setCreating] = useState(false);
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
      if (panel?.matches(':hover') || panel?.querySelector(':focus-visible') || document.querySelector('dialog[open]')) return;
      setPeek(false);
    }, 280);
  }

  function changePin(value: boolean) {
    hide();
    setPinned(value);
    localStorage.setItem(key, value ? 'expanded' : 'collapsed');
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
      if (small) { setPeek(false); setDragging(false); }
      else setDrawerOpen(false);
      setWidth(clamp(Number(localStorage.getItem(key + '-width')) || defaultWidth));
    };
    addEventListener('resize', resize);
    return () => { removeEventListener('resize', resize); cancelHide(); };
  }, [key]);

  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape' && peek && !dragging) {
        hide();
        toggle.current?.focus({ preventScroll: true });
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'b' && !event.repeat
          && !(event.target as HTMLElement)?.closest('textarea, input, [contenteditable]')) {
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
    localStorage.setItem(key + '-width', String(next));
  }

  const content = <>
    <WorkspaceTabs key={key} storageKey={key} team={variant === 'team'} spaces={spaces} teamTools={teamTools}
      close={hide} createSpace={() => setCreating(true)} controls={<>
      {mobile ? <Button variant="ghost" size="icon" aria-label="Close sidebar" onClick={hide}><X /></Button>
        : <Button variant="ghost" size="icon" aria-label={pinned ? 'Collapse sidebar' : 'Pin sidebar'}
          title={pinned ? 'Collapse sidebar (⌘/Ctrl B)' : 'Keep sidebar open (⌘/Ctrl B)'} onClick={() => changePin(!pinned)}>
          {pinned ? <PanelLeftClose /> : <Pin />}
        </Button>}
      {!mobile && !pinned && <Button variant="ghost" size="icon" title="Hide sidebar" aria-label="Hide sidebar" onClick={hide}><X /></Button>}
    </>}>{navigation(hide)}</WorkspaceTabs>
    <div className="workspace-side-foot">{footer}</div>
  </>;

  return <div className="workspace-shell" data-pinned={pinned && !mobile} data-workspace={variant}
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
    <main className="workspace-main" id="main-content">
      <header className="workspace-topbar">
        <div className="workspace-location">
          {(mobile || !pinned) && <Button ref={toggle} variant="ghost" size="icon" aria-label="Open sidebar"
            title="Open sidebar" aria-expanded={visible} aria-controls={sidebarId}
            onClick={event => visible ? hide() : open(event.detail === 0)}><PanelLeft /></Button>}
          {title}
        </div>
        <div className="workspace-actions">{actions}</div>
      </header>
      {children}
    </main>
  </div>;
}
