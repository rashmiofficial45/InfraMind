import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export type MenuItem = { id: string; group?: string; icon: ReactNode; title: string; detail?: string; run: () => void };

// Focus stays in the question box. The text field announces the highlighted row.
export function ComposerMenu({ id, kind, label, items, active, setActive, empty, note }: {
  id: string;
  kind: 'file' | 'command';
  label: string;
  items: MenuItem[];
  active: number;
  setActive: (index: number) => void;
  empty: string;
  note?: string;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ below: boolean; height: number }>({ below: false, height: 320 });
  useLayoutEffect(() => {
    const form = menu.current?.parentElement;
    if (!form) return;
    const measure = () => {
      const box = form.getBoundingClientRect();
      const top = form.closest('.chat-panel')?.getBoundingClientRect().top ?? 0;
      const above = box.top - Math.max(top, 0) - 16;
      const under = (window.visualViewport?.height ?? window.innerHeight) - box.bottom - 16;
      const below = above < 320 && under > above;
      setPlace({ below, height: Math.max(96, Math.min(340, below ? under : above)) });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);
  useLayoutEffect(() => {
    menu.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, items.length]);
  return <div className="composer-menu" ref={menu} data-kind={kind} data-below={place.below} style={{ maxHeight: place.height }}
    onPointerDown={event => event.preventDefault()}>
    <div id={id} role="listbox" aria-label={label} className="composer-menu-list">
      {items.map((item, index) => <div key={item.id} role="presentation">
        {item.group && item.group !== items[index - 1]?.group && <div className="composer-menu-group" role="presentation">{item.group}</div>}
        <button type="button" role="option" tabIndex={-1} id={`${id}-${index}`} aria-selected={index === active}
          onPointerMove={() => { if (index !== active) setActive(index); }} onClick={item.run}>
          <span className="composer-menu-icon" aria-hidden="true">{item.icon}</span>
          <span className="composer-menu-title">{item.title}</span>
          {item.detail && <small>{item.detail}</small>}
        </button>
      </div>)}
    </div>
    {!items.length && <p role="status">{empty}</p>}
    {note && <p>{note}</p>}
    <div className="composer-menu-keys" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> choose</span><span><kbd>esc</kbd> close</span></div>
  </div>;
}
