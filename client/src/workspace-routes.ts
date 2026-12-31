import type { SpaceRecord } from '../../shared/contracts';

export function spaceRoute(hash: string, draft = false) {
  if (hash === '#ask-files' || (!hash && !draft)) return { home: true, id: undefined, chat: true };
  const thread = /^#spaces\/([a-f0-9]{24})\/chat\/([a-f0-9]{24})$/i.exec(hash);
  if (thread) return { home: false, id: thread[1].toLowerCase(), chat: true, thread: thread[2].toLowerCase() };
  const match = /^#spaces(?:\/([a-f0-9]{24})(\/chat)?)?$/i.exec(hash);
  if (match) return { id: match[1]?.toLowerCase(), chat: !!match[2], home: false };
  if (hash === '#files') return { id: undefined, chat: false, home: true };
  return null;
}

// The API returns newest first. Creating another space shouldn't change the landing folder.
export function homeSpace(spaces: SpaceRecord[]) {
  return spaces.find(s => s.name.normalize('NFKC').toLowerCase() === 'my files') ?? spaces.at(-1);
}

export function chatHash(team: boolean, spaceId?: string, thread?: string) {
  const base = spaceId ? '#spaces/' + spaceId + '/chat' : team ? '#copilot' : '#chat';
  return thread ? base + '/' + thread : base;
}

export function workspaceThread(hash: string) {
  return /^#(?:copilot|chat)\/([a-f0-9]{24})$/i.exec(hash)?.[1].toLowerCase();
}
