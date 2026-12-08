import type { Evidence, Role, Strategy } from '../shared/contracts.js';
import { HttpError } from './config.js';
import { visibleDocuments } from './knowledge.js';
import { Chunk, Document, Incident } from './models.js';
import type { Ollama } from './ollama.js';
import { rank, validVector } from './rag.js';
import type { Passage } from './rag.js';

export class Retrieval {
  constructor(private ai: Ollama, private model: string, private topK = 4) {}

  private async documents(role: Role, strategy: Strategy, ids?: string[], retries = 2): Promise<Passage[]> {
    const needsVector = strategy !== 'keyword';
    const eligible = {
      status: 'ready', ...visibleDocuments(role), ...(needsVector ? { embeddingModel: this.model } : {}),
      ...(ids ? { _id: { $in: ids } } : {}),
    };
    const docs = await Document.find(eligible).select('_id activeRevision parts').lean();
    if (!docs.length) return [];
    const revisions = docs.flatMap(doc => doc.activeRevision ? [doc.activeRevision] : []);
    const legacy = docs.flatMap(doc => doc.activeRevision ? [] : [doc._id]);
    const chunks = await Chunk.find({
      documentId: { $in: docs.map(doc => doc._id) }, ...(needsVector ? { embeddingModel: this.model } : {}),
      $or: [
        ...(revisions.length ? [{ revision: { $in: revisions } }] : []),
        ...(legacy.length ? [{ revision: null, documentId: { $in: legacy } }] : []),
      ],
    }).select('documentId revision title part page text' + (needsVector ? ' embedding' : '')).limit(5001).lean();
    if (chunks.length > 5000) throw new HttpError(422, 'Knowledge search is limited to 5,000 chunks.');
    const active = new Map(docs.map(doc => [String(doc._id), doc.activeRevision ?? null]));
    const counts = new Map<string, number>();
    const passages = chunks.flatMap((chunk): Passage[] => {
      const recordId = String(chunk.documentId);
      if (active.get(recordId) !== (chunk.revision ?? null)) return [];
      counts.set(recordId, 1 + (counts.get(recordId) ?? 0));
      return [{ recordId, kind: 'document', title: chunk.title, part: chunk.part,
        text: chunk.text, embedding: chunk.embedding, passageId: String(chunk._id),
        ...(chunk.page != null ? { page: chunk.page } : {}),
      }];
    });
    // A reader can have captured the old pointer just before the old chunks were retired.
    const incomplete = docs.filter(doc => counts.get(String(doc._id)) !== doc.parts);
    if (incomplete.length) {
      const latest = await Document.find({ ...eligible, _id: { $in: incomplete.map(doc => doc._id) } })
        .select('_id activeRevision').lean();
      if (latest.length !== incomplete.length || latest.some(doc => (doc.activeRevision ?? null) !== active.get(String(doc._id)))) {
        if (!retries) throw new HttpError(503, 'The knowledge index changed during retrieval. Try again.');
        return this.documents(role, strategy, ids, retries - 1);
      }
    }
    return passages;
  }

  async compareQueries(queries: string[], role: Role, strategy: Strategy, ids: string[]) {
    const docs = await this.documents(role, strategy, ids);
    if (strategy === 'keyword') return queries.map(query => rank(query, [], docs, 4, strategy));
    const results = [];
    for (let start = 0; start < queries.length; start += 8) {
      const batch = queries.slice(start, start + 8);
      const vectors = await this.ai.embed(batch);
      results.push(...batch.map((query, i) => rank(query, vectors[i], docs, 4, strategy)));
    }
    return results;
  }

  async retrieve(query: string, role: Role, strategy: Strategy, corpus: 'all' | 'documents' | 'incidents',
      signal?: AbortSignal, onEmbedding?: (ms: number) => void,
      onStage?: (stage: 'embedding' | 'retrieval') => void, components: string[] = []): Promise<Evidence[]> {
    signal?.throwIfAborted();
    const passages = corpus === 'incidents' ? [] : await this.documents(role, strategy);
    const needsVector = strategy !== 'keyword';

    const resolved = corpus === 'documents' ? [] : await Incident.find({
      status: 'Resolved', resolution: { $nin: ['', null] },
    }).sort({ updatedAt: -1 }).limit(50).lean();
    signal?.throwIfAborted();
    if (!passages.length && !resolved.length) return [];
    let vector: number[] = [];
    let componentVectors: number[][] = [];
    if (needsVector) {
      onStage?.('embedding');
      const embeddingStart = performance.now();
      [vector, ...componentVectors] = await this.ai.embed([query, ...components], signal);
      onEmbedding?.(performance.now() - embeddingStart);
      onStage?.('retrieval');
    }
    const historical = resolved.map(item => ({
      item,
      passage: {
        recordId: item._id.toString(), kind: 'incident' as const, title: item.title, part: 1,
        text: `${item.description.slice(0, 850)} Resolution: ${item.resolution?.slice(0, 950) ?? ''}`,
        embedding: item.embeddingModel === this.model && validVector(item.embedding, vector.length) ? item.embedding : undefined,
      },
    }));
    if (needsVector) {
      const missing = historical.filter(({ passage }) => !passage.embedding);
      for (let i = 0; i < missing.length; i += 8) {
        const batch = missing.slice(i, i + 8);
        onStage?.('embedding');
        const vectors = await this.ai.embed(batch.map(({ passage }) => passage.title + ' ' + passage.text), signal);
        onStage?.('retrieval');
        signal?.throwIfAborted();
        await Promise.all(batch.map(async ({ item, passage }, index) => {
          if (!validVector(vectors[index], vector.length)) return;
          passage.embedding = vectors[index];
          await Incident.updateOne({ _id: item._id, updatedAt: item.updatedAt }, {
            embedding: passage.embedding, embeddingModel: this.model,
          }, { timestamps: false });
        }));
      }
    }
    signal?.throwIfAborted();
    passages.push(...historical.map(({ passage }) => passage));
    const ranked = rank(query, vector, passages, this.topK, strategy);
    const byPart = components.flatMap((part, i) => rank(part, componentVectors[i] ?? [], passages, 1, strategy));
    const selected = new Map<string, typeof ranked[number]>();
    for (const passage of [...byPart, ...ranked]) {
      const key = passage.passageId ?? `${passage.kind}:${passage.recordId}:${passage.part}`;
      if (!selected.has(key)) selected.set(key, passage);
    }
    return [...selected.values()].slice(0, this.topK).map(({ embedding: _embedding, ...source }, index) => ({
      ...source, id: index + 1,
    }));
  }
}
