import type { LookupMode, PublicLookup, ToolResult } from '../../shared/lookup';
import type { AnswerStyle } from '../../shared/answer-style';
import type { Citation, Evidence, Turn } from '../../shared/contracts';

export class ApiError extends Error {
  constructor(public status: number, message: string, public retryAfter?: number) { super(message); }
}

const offline = 'Can’t reach the InfraMind server. Check that the app and MongoDB are running, then try again.';

function withRequestId(message: string, response: Response) {
  const requestId = response.headers.get('X-Request-Id');
  return requestId && /^[a-f0-9-]{36}$/i.test(requestId) ? `${message} Request ID ${requestId}.` : message;
}

async function responseError(response: Response) {
  const body = await response.json().catch(() => ({}));
  const unavailable = [502, 503, 504].includes(response.status);
  const message = typeof body?.error === 'string' ? body.error : unavailable ? offline : `Request failed (${response.status}).`;
  return new ApiError(response.status, response.status >= 500 ? withRequestId(message, response) : message, Number(response.headers.get('retry-after')) || undefined);
}

let bearer: (() => Promise<string | null>) | undefined;
export function installBearer(getToken: NonNullable<typeof bearer>) {
  bearer = getToken;
  return () => { if (bearer === getToken) bearer = undefined; };
}

async function fetchApi(path: string, options?: RequestInit) {
  try {
    // A personal workspace and a team session can coexist in one browser. Send only the active
    // provider’s credentials so a missing token cannot fall back to a team cookie.
    if (bearer && path !== '/demo/chat') {
      const token = await bearer();
      if (!token) throw new ApiError(401, 'Please sign in again.');
      const headers = new Headers(options?.headers);
      headers.set('Authorization', 'Bearer ' + token);
      options = { ...options, headers, credentials: 'omit' };
    }
    return await fetch('/api' + path, options);
  } catch (error) {
    if (error instanceof TypeError && !options?.signal?.aborted) throw new ApiError(0, offline);
    throw error;
  }
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetchApi(path, options);
  if (!response.ok) throw await responseError(response);
  if (response.status === 204) return undefined as T;
  return response.json();
}

export const json = (body: object, method = 'POST'): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

type ChatProgressStage = 'queue' | 'searching' | 'context' | 'generating' | 'verifying';
type ChatEvent =
  | { type: 'progress'; message: string; stage?: ChatProgressStage }
  | ({ type: 'tool'; provider: string } & PublicLookup)
  | { type: 'sources'; sources: Evidence[] }
  | { type: 'citations'; tool?: ToolResult; citations: Citation[]; sources: Evidence[] }
  | { type: 'token'; text: string }
  | { type: 'done'; askedAt?: string; execution?: Turn['execution']; tool?: ToolResult; scopedFile?: Turn['scopedFile']; conversationId: string; answer: string; state: Turn['state']; refused?: boolean; citations?: Citation[]; sources?: Evidence[] }
  | { type: 'error'; error: string };

export async function cancelChat(cancelId: string) {
  try {
    await fetchApi('/chat/cancel', { ...json({ cancelId }), keepalive: true });
  } catch {
    // Best-effort cancellation classification; local AbortController still stops the stream immediately.
  }
}

export async function streamChat(
  input: { question: string; general?: boolean; fileId?: string; mode?: LookupMode; style?: AnswerStyle; conversationId?: string; spaceId?: string; incidentId?: string; cancelId?: string },
  signal: AbortSignal, onEvent: (event: ChatEvent) => void, demoIndex?: number,
) {
  // Guest requests carry only the preset ID. A signed-in visitor can try the same public demo
  // without sending a session cookie or private chat context.
  const response = demoIndex === undefined ? await fetchApi('/chat', { ...json(input), signal })
    : await fetchApi('/demo/chat', { ...json({ index: demoIndex }), signal, credentials: 'omit' });
  if (!response.ok) throw await responseError(response);
  if (!response.body) throw new Error('The response stream is unavailable.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) throw new Error(withRequestId('The connection closed before the answer finished.', response));
      // A read can split a UTF-8 character or contain several events. Keep decoder state across
      // reads and parse only complete frames.
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (!frame.startsWith('data: ')) continue;
        const event: ChatEvent = JSON.parse(frame.slice(6));
        if (event.type === 'error') throw new Error(withRequestId(event.error, response));
        onEvent(event);
        if (event.type === 'done') return;
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function indexFile<T>(path: string, body: FormData, signal: AbortSignal,
    progress: (completed: number, total: number) => void,
    onUploadProgress?: (loaded: number, total: number) => void): Promise<T & { __accepted?: boolean }> {
  // Use XHR when upload progress tracking is requested (distinguishes byte transfer from server processing).
  if (onUploadProgress && typeof XMLHttpRequest !== 'undefined') {
    const token = bearer && path !== '/demo/chat' ? await bearer() : undefined;
    if (bearer && path !== '/demo/chat' && !token) throw new ApiError(401, 'Please sign in again.');
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api' + path, true);
      xhr.setRequestHeader('Accept', 'application/json');
      if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token);
      xhr.upload.onprogress = evt => {
        if (evt.lengthComputable) onUploadProgress(evt.loaded, evt.total);
      };
      const onAbort = () => xhr.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      xhr.onload = () => {
        signal.removeEventListener('abort', onAbort);
        const parsed = (() => { try { return JSON.parse(xhr.responseText || '{}'); } catch { return {}; } })();
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(xhr.status === 202 ? { ...parsed, __accepted: true } : parsed);
          return;
        }
        const retryAfter = Number(xhr.getResponseHeader('retry-after')) || undefined;
        const msg = typeof parsed?.error === 'string' ? parsed.error : `Request failed (${xhr.status}).`;
        reject(new ApiError(xhr.status, msg, retryAfter));
      };
      xhr.onerror = () => {
        signal.removeEventListener('abort', onAbort);
        reject(new ApiError(0, offline));
      };
      xhr.onabort = () => {
        signal.removeEventListener('abort', onAbort);
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      };
      xhr.send(body);
    });
  }
  const response = await fetchApi(path, {method:'POST', body, signal, headers:{Accept:'application/x-ndjson'}});
  if (!response.ok) throw await responseError(response);
  if (response.status === 202) return { ...(await response.json()), __accepted: true };
  if (!response.headers.get('content-type')?.includes('application/x-ndjson')) return response.json();
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  // A lost connection can hide a successful save. Only the final record confirms indexing, so let
  // the user check the file list before resubmitting.
  const interrupted = 'Upload interrupted. Check your files before retrying.';
  if (!reader) throw new Error(interrupted);
  let buffer = '';
  try {
    for (;;) {
      const {value,done} = await reader.read();
      signal.throwIfAborted();
      if (done) throw new Error(interrupted);
      buffer += value;
      let boundary;
      while ((boundary=buffer.indexOf('\n'))>=0) {
        const frame=JSON.parse(buffer.slice(0,boundary));
        buffer=buffer.slice(boundary+1);
        if (frame.type==='progress') progress(frame.completed,frame.total);
        if (frame.type==='error') throw new Error(withRequestId(frame.error,response));
        if (frame.type==='done' && frame.record?._id) return frame.record;
      }
    }
  } finally {
    void reader.cancel().catch(()=>undefined);
    reader.releaseLock();
  }
}
