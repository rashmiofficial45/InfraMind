import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import './popover-menu.css';

// The native popover sits above the sidebar's scroll area and the mobile drawer, and closes on
// Escape or an outside click.
export function PopoverMenu({ label, className, disabled, trigger, side = 'below', children }: {
  label: string;
  className?: string;
  disabled?: boolean;
  trigger: ReactNode;
  side?: 'below' | 'above';
  children: ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const rows = () => [...menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []];

  function place() {
    const panel = menu.current;
    const anchor = button.current?.getBoundingClientRect();
    if (!panel || !anchor) return;
    const { offsetWidth: width, offsetHeight: height } = panel;
    const below = anchor.bottom + 6;
    const above = anchor.top - height - 6;
    const top = side === 'above' ? (above >= 8 ? above : below) : (below + height <= innerHeight - 8 ? below : above);
    panel.style.left = Math.max(8, Math.min(side === 'above' ? anchor.left : anchor.right - width, innerWidth - width - 8)) + 'px';
    panel.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px';
  }

  function onKeyDown(event: KeyboardEvent) {
    const items = rows();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key];
    if (next === undefined) {
      if (event.key === 'Tab') menu.current?.hidePopover();
      return;
    }
    event.preventDefault();
    items.at(next % items.length)?.focus();
  }

  return <>
    <button ref={button} type="button" className={className} disabled={disabled} aria-label={label} aria-haspopup="menu"
      aria-controls={id} popoverTarget={id}>{trigger}</button>
    <div ref={menu} id={id} popover="auto" role="menu" aria-label={label} className="popover-menu"
      onKeyDown={onKeyDown}
      onToggle={event => {
        if (event.newState !== 'open') return;
        place();
        rows()[0]?.focus({ preventScroll: true });
      }}
      onClick={event => { if ((event.target as Element).closest('[role="menuitem"]')) menu.current?.hidePopover(); }}>
      {children}
    </div>
  </>;
}

export function MenuRow({ icon, hint, danger, onClick, href, children }: {
  icon: ReactNode;
  hint?: ReactNode;
  danger?: boolean;
  onClick?: () => void;
  href?: string;
  children: ReactNode;
}) {
  const content = <>{icon}<span>{children}</span>{hint && <small aria-hidden="true">{hint}</small>}</>;
  return href ? <a role="menuitem" tabIndex={-1} href={href}>{content}</a>
    : <button type="button" role="menuitem" tabIndex={-1} data-danger={danger} onClick={onClick}>{content}</button>;
}
