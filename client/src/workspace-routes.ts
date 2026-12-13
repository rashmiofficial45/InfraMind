import type { SpaceRecord } from '../../shared/contracts';

export function spaceRoute(hash: string, draft = false) {
  if (hash === '#ask-files') return { home: true, id: undefined, chat: true };
  const thread = /^#spaces\/([a-f0-9]{24})\/chat\/([a-f0-9]{24})$/i.exec(hash);
  if (thread) return { home: false, id: thread[1].toLowerCase(), chat: true, thread: thread[2].toLowerCase() };
  const match = /^#spaces(?:\/([a-f0-9]{24})(\/chat)?)?$/i.exec(hash);
  if (match) return { id: match[1]?.toLowerCase(), chat: !!match[2], home: false };
  if (hash === '#files' || (!hash && !draft)) return { id: undefined, chat: false, home: true };
  return null;
}

// The API returns newest first. Creating another space shouldn't change the landing folder.
export function homeSpace(spaces: SpaceRecord[]) {
  return spaces.find(s => s.name.normalize('NFKC').toLowerCase() === 'my files') ?? spaces.at(-1);
}

export function sectionIndex(hash: string, draft = false) {
  const route = spaceRoute(hash, draft);
  if (route?.chat) return 3;
  if (route) return route.home || route.id ? 0 : 2;
  if (!hash || hash === '#chat' || hash === '#copilot') return 1;
  return -1;
}
