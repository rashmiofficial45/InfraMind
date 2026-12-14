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

type ChatEvent =
  | { type: 'progress'; message: string }
  | ({ type: 'tool'; provider: string } & PublicLookup)
  | { type: 'sources'; sources: Evidence[] }
  | { type: 'citations'; tool?: ToolResult; citations: Citation[]; sources: Evidence[] }
  | { type: 'token'; text: string }
  | { type: 'done'; execution?: Turn['execution']; tool?: ToolResult; conversationId: string; answer: string; state: Turn['state']; citations?: Citation[]; sources?: Evidence[] }
  | { type: 'error'; error: string };

export async function streamChat(
  input: { question: string; fileId?: string; mode?: LookupMode; style?: AnswerStyle; conversationId?: string; spaceId?: string; incidentId?: string },
  signal: AbortSignal, onEvent: (event: ChatEvent) => void, demoIndex?: number,
) {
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
    progress: (completed: number, total: number) => void): Promise<T> {
  const response = await fetchApi(path, {method:'POST', body, signal, headers:{Accept:'application/x-ndjson'}});
  if (!response.ok) throw await responseError(response);
  if (!response.headers.get('content-type')?.includes('application/x-ndjson')) return response.json();
  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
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
