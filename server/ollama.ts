import { HttpError } from './config.js';
import type { Config } from './config.js';
import { evidenceInstructions, validVector } from './rag.js';

const timeout = 180_000;

export async function* readNdjson(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  let ended = false;
  try {
    while (!ended) {
      const { value, done } = await reader.read();
      ended = done;
      pending += decoder.decode(value, { stream: !done });
      let boundary;
      while ((boundary = pending.indexOf('\n')) >= 0) {
        if (boundary > 1_000_000) throw new Error('Ollama stream frame exceeds the limit.');
        const line = pending.slice(0, boundary).trim();
        pending = pending.slice(boundary + 1);
        if (line) yield JSON.parse(line);
      }
      if (pending.length > 1_000_000) throw new Error('Ollama stream frame exceeds the limit.');
    }
    if (pending.trim()) yield JSON.parse(pending);
  } finally {
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export class Ollama {
  private active = false;

  constructor(private config: Config) {}

  get busy() { return this.active; }

  async exclusive<T>(run: () => Promise<T>) {
    if (this.active) throw new HttpError(429, 'AI is busy. Try again after the current operation.');
    this.active = true;
    try { return await run(); }
    finally { this.active = false; }
  }

  async health() {
    const { ollama, chat, embed } = this.config;
    try {
      const response = await fetch(ollama + '/api/tags', { signal: AbortSignal.timeout(2000) });
      if (!response.ok) throw new Error();
      const data = await response.json() as { models?: { name?: string; model?: string }[] };
      const tags = new Set((data.models ?? []).map(item => item.name || item.model));
      const installed = (name: string) => tags.has(name) || (!name.includes(':') && tags.has(name + ':latest'));
      return { ollama: true, chatReady: installed(chat), embeddingReady: installed(embed) };
    } catch {
      return { ollama: false, chatReady: false, embeddingReady: false };
    }
  }

  private async post(path: string, body: object, signal?: AbortSignal) {
    const deadline = AbortSignal.timeout(timeout);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    try {
      const response = await fetch(this.config.ollama + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: requestSignal,
      });
      if (response.ok) return response;
      await response.body?.cancel();
      const message = response.status === 404 ? 'The configured Ollama model is missing.' : `Ollama returned HTTP ${response.status}.`;
      throw new HttpError(503, message);
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (error instanceof HttpError) throw error;
      throw new HttpError(503, deadline.aborted ? 'Ollama timed out.' : 'Ollama is unavailable.');
    }
  }

  async embed(input: string[], signal?: AbortSignal) {
    const response = await this.post('/api/embed', {
      model: this.config.embed, input, keep_alive: this.config.keepAlive,
    }, signal);
    const { embeddings } = await response.json() as { embeddings?: unknown[] };
    if (!Array.isArray(embeddings) || embeddings.length !== input.length
      || !validVector(embeddings[0]) || !embeddings.every(vector => validVector(vector, (embeddings[0] as number[]).length))) {
      throw new HttpError(502, 'Ollama returned invalid embeddings.');
    }
    return embeddings as number[][];
  }

  async generate(prompt: string, onToken: (text: string) => Promise<void>, signal: AbortSignal) {
    const response = await this.post('/api/chat', {
      model: this.config.chat, stream: true, think: false, keep_alive: this.config.keepAlive,
      options: { num_ctx: 4096, num_predict: 500, temperature: 0.2 },
      messages: [{ role: 'system', content: evidenceInstructions }, { role: 'user', content: prompt }],
    }, signal);
    if (!response.body) throw new HttpError(502, 'Ollama returned an empty response.');
    for await (const frame of readNdjson(response.body)) {
      if (frame.error) throw new HttpError(502, 'Ollama interrupted generation.');
      if (typeof frame.message?.content === 'string' && frame.message.content) await onToken(frame.message.content);
      if (frame.done === true) {
        const tokens = Number.isFinite(frame.eval_count) && frame.eval_count >= 0 ? frame.eval_count : undefined;
        const tokensPerSecond = tokens !== undefined && Number.isFinite(frame.eval_duration) && frame.eval_duration > 0
          ? tokens / (frame.eval_duration / 1e9) : undefined;
        return { tokens, tokensPerSecond };
      }
    }
    throw new HttpError(502, 'Ollama closed the stream before generation finished.');
  }
}
