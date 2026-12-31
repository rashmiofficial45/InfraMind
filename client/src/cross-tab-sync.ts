// Account-scoped cross-tab invalidation bus.
// Primary: BroadcastChannel (zero disk writes, instant same-origin tab delivery).
// Fallback: localStorage 'storage' event for environments where BroadcastChannel is unavailable.
// Payloads intentionally carry ONLY IDs and action types — never message text, titles, or file names.

export type ConversationSyncAction = 'created' | 'updated' | 'deleted' | 'pinned' | 'unpinned' | 'renamed';

export type SyncEvent =
  | {
      kind: 'conversation';
      action: ConversationSyncAction;
      accountId: string;
      conversationId?: string;
      spaceId?: string;
      at: number;
      nonce: string;
    }
  | {
      kind: 'space-files';
      accountId: string;
      spaceId?: string;
      at: number;
      nonce: string;
    };

export const SYNC_CHANNEL_NAME = 'inframind-sync-v1';
export const SYNC_STORAGE_KEY = 'inframind-sync-event-v1';

const VALID_ACTIONS = new Set<string>(['created', 'updated', 'deleted', 'pinned', 'unpinned', 'renamed']);
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function makeNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function parseSyncEvent(raw: unknown): SyncEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const msg = raw as Record<string, unknown>;
  if (typeof msg.accountId !== 'string' || !ID_RE.test(msg.accountId)) return null;
  if (typeof msg.at !== 'number' || !Number.isFinite(msg.at)) return null;
  if (typeof msg.nonce !== 'string' || msg.nonce.length < 4 || msg.nonce.length > 64) return null;
  const spaceId = typeof msg.spaceId === 'string' && /^[a-f0-9]{24}$/i.test(msg.spaceId) ? msg.spaceId.toLowerCase() : undefined;
  if (msg.kind === 'space-files') {
    return { kind: 'space-files', accountId: msg.accountId, ...(spaceId ? { spaceId } : {}), at: msg.at, nonce: msg.nonce };
  }
  if (msg.kind === 'conversation' && typeof msg.action === 'string' && VALID_ACTIONS.has(msg.action)) {
    const conversationId = typeof msg.conversationId === 'string' && /^[a-f0-9]{24}$/i.test(msg.conversationId)
      ? msg.conversationId.toLowerCase() : undefined;
    return {
      kind: 'conversation',
      action: msg.action as ConversationSyncAction,
      accountId: msg.accountId,
      ...(conversationId ? { conversationId } : {}),
      ...(spaceId ? { spaceId } : {}),
      at: msg.at,
      nonce: msg.nonce,
    };
  }
  return null;
}

export interface SyncTransport {
  post(event: SyncEvent): void;
  subscribe(handler: (event: SyncEvent) => void): () => void;
}

function createBrowserTransport(): SyncTransport {
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== 'undefined') {
    try {
      channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
    } catch {
      channel = null;
    }
  }
  return {
    post(event) {
      if (channel) {
        try {
          channel.postMessage(event);
          return;
        } catch {
          // Fall through to storage event fallback.
        }
      }
      try {
        window.localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(event));
      } catch {
        // Storage unavailable in restricted browser contexts.
      }
    },
    subscribe(handler) {
      const onChannel = (ev: MessageEvent) => {
        const parsed = parseSyncEvent(ev.data);
        if (parsed) handler(parsed);
      };
      const onStorage = (ev: StorageEvent) => {
        if (ev.key !== SYNC_STORAGE_KEY || !ev.newValue) return;
        try {
          const parsed = parseSyncEvent(JSON.parse(ev.newValue));
          if (parsed) handler(parsed);
        } catch {
          // Ignore malformed storage entries.
        }
      };
      if (channel) {
        channel.addEventListener('message', onChannel);
        return () => channel?.removeEventListener('message', onChannel);
      }
      if (typeof window !== 'undefined') {
        window.addEventListener('storage', onStorage);
        return () => window.removeEventListener('storage', onStorage);
      }
      return () => {};
    },
  };
}

export function createSyncBus(transport: SyncTransport) {
  const seenNonces: string[] = [];
  const seenSet = new Set<string>();
  const listeners = new Set<(event: SyncEvent) => void>();
  let unsubscribeTransport: (() => void) | null = null;

  const remember = (nonce: string) => {
    if (seenSet.has(nonce)) return false;
    seenSet.add(nonce);
    seenNonces.push(nonce);
    if (seenNonces.length > 64) {
      const oldest = seenNonces.shift();
      if (oldest) seenSet.delete(oldest);
    }
    return true;
  };

  const ensureAttached = () => {
    if (unsubscribeTransport) return;
    unsubscribeTransport = transport.subscribe(event => {
      if (!remember(event.nonce)) return;
      for (const listener of listeners) listener(event);
    });
  };

  const publish = (event: SyncEvent) => {
    remember(event.nonce);
    transport.post(event);
  };

  return {
    publishConversation(accountId: string, action: ConversationSyncAction, conversationId?: string, spaceId?: string) {
      if (!accountId || !ID_RE.test(accountId)) return;
      const event = parseSyncEvent({
        kind: 'conversation',
        action,
        accountId,
        ...(conversationId ? { conversationId } : {}),
        ...(spaceId ? { spaceId } : {}),
        at: Date.now(),
        nonce: makeNonce(),
      });
      if (event) publish(event);
    },
    publishSpaceFiles(accountId: string, spaceId?: string) {
      if (!accountId || !ID_RE.test(accountId)) return;
      const event = parseSyncEvent({
        kind: 'space-files',
        accountId,
        ...(spaceId ? { spaceId } : {}),
        at: Date.now(),
        nonce: makeNonce(),
      });
      if (event) publish(event);
    },
    subscribe(accountId: string, handler: (event: SyncEvent) => void): () => void {
      if (!accountId) return () => {};
      ensureAttached();
      const filtered = (event: SyncEvent) => {
        if (event.accountId === accountId) handler(event);
      };
      listeners.add(filtered);
      return () => {
        listeners.delete(filtered);
        if (!listeners.size && unsubscribeTransport) {
          unsubscribeTransport();
          unsubscribeTransport = null;
        }
      };
    },
  };
}

let defaultBus: ReturnType<typeof createSyncBus> | undefined;
function bus() {
  defaultBus ??= createSyncBus(createBrowserTransport());
  return defaultBus;
}

export const publishConversationSync = (accountId: string, action: ConversationSyncAction, conversationId?: string, spaceId?: string) =>
  bus().publishConversation(accountId, action, conversationId, spaceId);

export const publishSpaceFilesSync = (accountId: string, spaceId?: string) =>
  bus().publishSpaceFiles(accountId, spaceId);

export const subscribeSync = (accountId: string, handler: (event: SyncEvent) => void) =>
  bus().subscribe(accountId, handler);
