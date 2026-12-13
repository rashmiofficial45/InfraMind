import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Folders, FolderClosed, FolderPlus, MessageSquareText,
  RotateCw, Sparkles, type LucideIcon } from 'lucide-react';
import type { SpaceRecord } from '../../shared/contracts';
import { homeSpace, sectionIndex, spaceRoute } from './workspace-routes';

export type WorkspaceTab = { href: string; name: string; icon: LucideIcon };
type TabProps = {
  storageKey: string;
  team: boolean;
  spaces?: SpaceRecord[] | null;
  teamTools?: WorkspaceTab[];
  controls: ReactNode;
  children: ReactNode;
  close: () => void;
  createSpace: () => void;
};

// Only traverse entries created inside this signed-in document. A reload or account switch resets the range.
let trail = { owner: '', start: '', index: -1, end: -1 };
function useTabHistory(owner: string, hash: string) {
  const [index, setIndex] = useState(0);
  useLayoutEffect(() => {
    if (trail.owner !== owner) trail = { owner, start: String(performance.now()), index: -1, end: -1 };
    const state = history.state?.infraTab;
    if (state?.start === trail.start) {
      trail.index = state.index;
      setIndex(state.index);
    } else {
      const next = ++trail.index;
      trail.end = next;
      history.replaceState({ ...history.state, infraTab: { start: trail.start, index: next } }, '');
      setIndex(next);
    }
  }, [owner, hash]);
  return { back: index > 0, forward: index < trail.end };
}

function Glyph({ tab }: { tab: WorkspaceTab }) {
  if (tab.icon === FolderClosed && tab.name.toLowerCase() !== 'my files') {
    const letters = tab.name.trim().split(/\s+/).slice(0, 2).map(word => [...word][0]).join('');
    const tint = [...tab.name].reduce((seed, char) => (seed * 31 + char.charCodeAt(0)) % 5, 0);
    return <span aria-hidden="true" className={'tab-glyph space-monogram tone-' + tint}>{letters}</span>;
  }
  if (tab.icon === Sparkles) return <img alt="" src="/inframind.svg" className="tab-glyph"/>;
  return <tab.icon className="tab-glyph" strokeWidth={1.85} aria-hidden="true"/>;
}

export function WorkspaceTabs({ storageKey, team, spaces, teamTools = [], controls, children, close, createSpace }: TabProps) {
  const { back, forward } = useTabHistory(storageKey, location.hash);
  const section = sectionIndex(location.hash, spaces === undefined);
  const route = spaceRoute(location.hash);
  const first = homeSpace(spaces ?? []);
  const current = route?.home ? first : spaces?.find(space => space._id === route?.id);
  const tabs: WorkspaceTab[] = [
    { href: '#files', name: 'My Files', icon: FolderClosed },
    { href: team ? '#copilot' : '#chat', name: 'Copilot', icon: Sparkles },
    { href: '#spaces', name: 'All Spaces', icon: Folders },
    { href: '#ask-files', name: 'Ask My Files', icon: MessageSquareText },
  ];
  const selectedTool = teamTools.find(tool => tool.href === location.hash);
  const title = current && current.name.toLowerCase() !== 'my files' ? (route?.chat ? 'Ask ' : '') + current.name
    : tabs[section]?.name ?? selectedTool?.name ?? 'Workspace';
  return <>
    <div className="workspace-side-head">
      <div className="sidebar-controls">{controls}</div>
      <div className="tab-toolbar">
        <button aria-label="Go back" title="Go back" disabled={!back} onClick={() => history.back()}><ChevronLeft/></button>
        <button aria-label="Go forward" title="Go forward" disabled={!forward} onClick={() => history.forward()}><ChevronRight/></button>
        <button aria-label="Reload page" title="Reload page" onClick={() => location.reload()}><RotateCw/></button>
      </div>
    </div>
    <div className="tab-address glass">
      <a href="/" title="InfraMind home" aria-label="InfraMind home"><img alt="" src="/inframind.svg" width="21" height="21"/></a>
      <strong title={title}>{title}</strong>
    </div>
    <div className="workspace-sections">
      <nav aria-label="Workspace sections" className="tab-tiles">
        {tabs.map((tab, index) => <a key={tab.href} href={tab.href} className="glass" onClick={close}
          aria-label={tab.name} title={tab.name} aria-current={section === index ? 'page' : undefined}>
          <Glyph tab={tab}/>
        </a>)}
      </nav>
    </div>
    <div className="workspace-side-body">
      {section === 2 && <nav className="space-directory" aria-label="Your spaces">
        <button className="tab-new tab-create" onClick={() => { close(); createSpace(); }}><FolderPlus size={18}/>New space</button>
        {spaces?.map(space => <div key={space._id} className="tab-row">
          <a href={'#spaces/' + space._id} onClick={close} title={space.name}>
            <Glyph tab={{ href: '', name: space.name, icon: FolderClosed }}/><span className="tab-name">{space.name}</span>
            <small>{space.files}</small>
          </a>
        </div>)}
      </nav>}
      {children}
      {!!teamTools.length && <details className="workspace-tools" open={!!selectedTool}>
        <summary>Workspace tools<ChevronDown size={15}/></summary>
        <nav aria-label="Workspace navigation">{teamTools.map(tool => <div className="tab-row" key={tool.href} data-active={selectedTool === tool}>
          <a href={tool.href} onClick={close} aria-current={selectedTool === tool ? 'page' : undefined}>
            <Glyph tab={tool}/><span className="tab-name">{tool.name}</span>
          </a>
        </div>)}</nav>
      </details>}
    </div>
  </>;
}
