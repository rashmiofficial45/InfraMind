import { createContext, useContext, useState, type ReactNode } from 'react';
import { drafts as sessionDrafts } from './storage';

export interface DraftValue {
  text: string;
  fileId?: string;
  updatedAt: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string | null): void;
}

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;
const STORAGE_PREFIX = 'inframind-chat-drafts-v1:';
const MAX_DRAFTS = 50;

export function draftScopeKey(spaceId?: string, conversationId?: string): string {
  const prefix = spaceId ? `space:${spaceId.toLowerCase()}` : 'global';
  return conversationId ? `${prefix}:chat:${conversationId.toLowerCase()}` : `${prefix}:new`;
}

function validKey(key: string): boolean {
  return /^(?:space:[a-f0-9]{24}|global):(?:new|chat:[a-f0-9]{24})$/.test(key);
}

function validFileId(value: unknown): string | undefined {
  return typeof value === 'string' && OBJECT_ID_RE.test(value) ? value.toLowerCase() : undefined;
}

function serializeDrafts(entries: Map<string, DraftValue>): string {
  const ordered = [...entries.entries()]
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
    .slice(0, MAX_DRAFTS);
  const obj: Record<string, DraftValue> = {};
  for (const [k, v] of ordered) obj[k] = v;
  return JSON.stringify(obj);
}

function loadDrafts(storageKey: string, storage: StorageLike): Map<string, DraftValue> {
  const map = new Map<string, DraftValue>();
  const raw = storage.getItem(storageKey);
  if (!raw) return map;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return map;
    const rows: [string, DraftValue][] = [];
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!validKey(key) || !value || typeof value !== 'object' || Array.isArray(value)) continue;
      const rec = value as Record<string, unknown>;
      const text = typeof rec.text === 'string' ? rec.text.slice(0, 2000) : '';
      const fileId = key.startsWith('space:') ? validFileId(rec.fileId) : undefined;
      if (!text && !fileId) continue;
      const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now();
      rows.push([key, { text, ...(fileId ? { fileId } : {}), updatedAt }]);
    }
    rows.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    for (const [k, v] of rows.slice(0, MAX_DRAFTS)) map.set(k, v);
  } catch {
    storage.setItem(storageKey, null);
  }
  return map;
}

export interface DraftStore {
  readonly accountId: string;
  get(key: string): DraftValue | undefined;
  set(key: string, value: { text: string; fileId?: string }): void;
  delete(key: string): void;
  /** Move a blank draft (e.g. after first message creates a conversation ID) without leaking file tags. */
  promote(fromKey: string, toKey: string, options?: { keepFileId?: boolean; clearText?: boolean }): void;
  /** Drop a deleted fileId only from empty-text drafts; non-empty drafts keep it locked for review. */
  clearDeletedFileFromEmptyDrafts(fileId: string, spaceId?: string): string[];
  clear(): void;
}

export function createDraftStore(accountId: string, storage: StorageLike = sessionDrafts): DraftStore {
  const storageKey = STORAGE_PREFIX + accountId;
  const entries = loadDrafts(storageKey, storage);

  const persist = () => {
    if (!entries.size) storage.setItem(storageKey, null);
    else storage.setItem(storageKey, serializeDrafts(entries));
  };

  const prune = () => {
    if (entries.size <= MAX_DRAFTS) return;
    const oldest = [...entries.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt);
    while (entries.size > MAX_DRAFTS && oldest.length) {
      const [key] = oldest.shift()!;
      entries.delete(key);
    }
  };

  return {
    accountId,
    get(key) {
      if (!validKey(key)) return undefined;
      return entries.get(key);
    },
    set(key, value) {
      if (!validKey(key)) return;
      const text = value.text.slice(0, 2000);
      const fileId = key.startsWith('space:') ? validFileId(value.fileId) : undefined;
      if (!text && !fileId) {
        if (entries.delete(key)) persist();
        return;
      }
      const prev = entries.get(key);
      if (prev && prev.text === text && prev.fileId === fileId) return;
      entries.set(key, { text, ...(fileId ? { fileId } : {}), updatedAt: Date.now() });
      prune();
      persist();
    },
    delete(key) {
      if (entries.delete(key)) persist();
    },
    promote(fromKey, toKey, options) {
      if (!validKey(fromKey) || !validKey(toKey) || fromKey === toKey) return;
      const source = entries.get(fromKey);
      if (!source) return;
      // Never move a draft across space boundaries.
      const fromSpace = fromKey.startsWith('space:') ? fromKey.split(':')[1] : 'global';
      const toSpace = toKey.startsWith('space:') ? toKey.split(':')[1] : 'global';
      if (fromSpace !== toSpace) return;
      const nextText = options?.clearText ? '' : source.text;
      const nextFileId = options?.keepFileId ? source.fileId : undefined;
      entries.delete(fromKey);
      if (nextText || nextFileId) {
        entries.set(toKey, { text: nextText, ...(nextFileId ? { fileId: nextFileId } : {}), updatedAt: Date.now() });
      }
      prune();
      persist();
    },
    clearDeletedFileFromEmptyDrafts(fileId, spaceId) {
      const target = validFileId(fileId);
      if (!target) return [];
      const prefix = spaceId ? `space:${spaceId.toLowerCase()}:` : undefined;
      const cleared: string[] = [];
      for (const [key, value] of entries) {
        if (prefix && !key.startsWith(prefix)) continue;
        if (value.fileId === target && !value.text.trim()) {
          entries.delete(key);
          cleared.push(key);
        }
      }
      if (cleared.length) persist();
      return cleared;
    },
    clear() {
      entries.clear();
      storage.setItem(storageKey, null);
    },
  };
}

export function clearAccountDrafts(accountId?: string, storage: StorageLike = sessionDrafts) {
  if (accountId) {
    storage.setItem(STORAGE_PREFIX + accountId, null);
    return;
  }
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const key = window.sessionStorage.key(i);
      if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.setItem(key, null);
  } catch { /* Restricted storage contexts are best effort. */ }
}

// Keyed by the signed-in account. Drafts (text + optional space-scoped fileId) survive
// switching chats, visiting Files, and page refreshes inside this tab, without leaking
// across accounts, spaces, or after sign-out.
const DraftContext = createContext<DraftStore | null>(null);

export function ChatDrafts({ accountId, children }: { accountId: string; children: ReactNode }) {
  const [store] = useState(() => createDraftStore(accountId));
  return <DraftContext.Provider value={store}>{children}</DraftContext.Provider>;
}

export function useChatDrafts() {
  const drafts = useContext(DraftContext);
  if (!drafts) throw new Error('Missing chat draft provider');
  return drafts;
}
