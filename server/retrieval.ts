import type { Evidence, Role, Strategy } from '../shared/contracts.js';
import { HttpError } from './config.js';
import { visibleDocuments } from './knowledge.js';
import { Chunk, Document, Incident } from './models.js';
import type { Ollama } from './ollama.js';
import { rank, validVector } from './rag.js';
import type { Passage } from './rag.js';

export class Retrieval {
  constructor(private ai: Ollama, private model: string) {}

  private async documents(role: Role, strategy: Strategy, ids?: string[]): Promise<Passage[]> {
    const needsVector = strategy !== 'keyword';
    const docs = await Document.find({
      status: 'ready', ...visibleDocuments(role), ...(needsVector ? { embeddingModel: this.model } : {}),
      ...(ids ? { _id: { $in: ids } } : {}),
    }).select('_id').lean();
    const chunks = await Chunk.find({
      documentId: { $in: docs.map(doc => doc._id) }, ...(needsVector ? { embeddingModel: this.model } : {}),
    }).select(needsVector ? 'documentId title part text embedding' : 'documentId title part text').limit(5001).lean();
    if (chunks.length > 5000) throw new HttpError(422, 'Knowledge search is limited to 5,000 chunks.');
    return chunks.map(chunk => ({
      recordId: chunk.documentId.toString(), kind: 'document', title: chunk.title,
      part: chunk.part, text: chunk.text, embedding: chunk.embedding,
    }));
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

  async retrieve(query: string, role: Role, strategy: Strategy, corpus: 'all' | 'documents' | 'incidents', signal?: AbortSignal): Promise<Evidence[]> {
    signal?.throwIfAborted();
    const passages = corpus === 'incidents' ? [] : await this.documents(role, strategy);
    const needsVector = strategy !== 'keyword';

    const resolved = corpus === 'documents' ? [] : await Incident.find({
      status: 'Resolved', resolution: { $nin: ['', null] },
    }).sort({ updatedAt: -1 }).limit(50).lean();
    if (!passages.length && !resolved.length) return [];
    const vector = needsVector ? (await this.ai.embed([query], signal))[0] : [];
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
        const vectors = await this.ai.embed(batch.map(({ passage }) => passage.title + ' ' + passage.text), signal);
        await Promise.all(batch.map(async ({ item, passage }, index) => {
          if (!validVector(vectors[index], vector.length)) return;
          passage.embedding = vectors[index];
          await Incident.updateOne({ _id: item._id, updatedAt: item.updatedAt }, {
            embedding: passage.embedding, embeddingModel: this.model,
          }, { timestamps: false });
        }));
      }
    }
    passages.push(...historical.map(({ passage }) => passage));
    return rank(query, vector, passages, 4, strategy).map(({ embedding: _embedding, ...source }, index) => ({
      ...source, id: index + 1,
    }));
  }
}
