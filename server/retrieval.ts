import type { Evidence, Role, Strategy } from '../shared/contracts.js';
import { HttpError } from './config.js';
import { complexDemoPassages } from './demo-corpus.js';
import { runbooks } from './samples.js';
import { visibleDocuments } from './knowledge.js';
import { Chunk as TeamChunk, Document as TeamDocument, SpaceChunk, SpaceFile, Incident } from './models.js';
import type { Ollama } from './ollama.js';
import { hierarchy } from './document-tree.js';
import { measuredCosine, squaredNorm, defaultRelevance, rank, validVector } from './rag.js';
import type { Passage } from './rag.js';

export class Retrieval {
  constructor(private ai: Ollama, private model: string, private topK = 4) {}

  private samples?: Passage[];

  private async visitorPassages(signal?: AbortSignal) {
    if (!this.samples) {
      const catalog: Passage[] = [
        ...runbooks.map(({ key, title, text }): Passage => ({
          recordId: key, passageId: key, kind: 'document', title, part: 1, text,
        })),
        ...complexDemoPassages,
      ];
      const vectors = await this.ai.embed(catalog.map(book => book.title + ' ' + book.text), signal);
      this.samples = catalog.map((book, i) => ({ ...book, embedding: vectors[i] }));
    }
    return this.samples.slice();
  }

  private async documents(role: Role, strategy: Strategy, ids?: string[], retries = 2, spaceId?: string, search?: {vectors:number[][]; signal?:AbortSignal}): Promise<Passage[]> {
    const Document = spaceId ? SpaceFile : TeamDocument;
    const Chunk = spaceId ? SpaceChunk : TeamChunk;
    const needsVector = strategy !== 'keyword';
    const eligible = {
      status: 'ready' as const, ...(spaceId ? { spaceId } : visibleDocuments(role)), ...(needsVector ? { embeddingModel: this.model } : {}),
      ...(ids ? { _id: { $in: ids } } : {}),
    };
    const docs = await Document.find(eligible).select('_id activeRevision parts').lean();
    if (!docs.length) return [];
    const revisions = docs.flatMap(doc => doc.activeRevision ? [doc.activeRevision] : []);
    const legacy = docs.flatMap(doc => doc.activeRevision ? [] : [doc._id]);
    const queries = search?.vectors.map(vector => {
      if (!validVector(vector,search.vectors[0].length)) throw new HttpError(502,'Invalid query embedding.');
      return {vector, norm:squaredNorm(vector)};
    });
    const chunks = Chunk.find({
      documentId: { $in: docs.map(doc => doc._id) }, ...(needsVector ? { embeddingModel: this.model } : {}),
      $or: [
        ...(revisions.length ? [{ revision: { $in: revisions } }] : []),
        ...(legacy.length ? [{ revision: null, documentId: { $in: legacy } }] : []),
      ],
    }).select('documentId revision title part page section text' + (needsVector ? ' embedding' : '')).limit(spaceId ? 12001 : 5001).lean().cursor({batchSize:96});
    const active = new Map(docs.map(doc => [String(doc._id), doc.activeRevision ?? null]));
    const counts = new Map<string, number>();
    const passages:Passage[]=[];
    const seen=new Set<string>();
    for await (const chunk of chunks) {
      search?.signal?.throwIfAborted();
      if(passages.length >= (spaceId ? 12000 : 5000)) throw new HttpError(422, 'The selected collection exceeds its passage budget.');
      const recordId = String(chunk.documentId);
      if (active.get(recordId) !== (chunk.revision ?? null)) continue;
      const key = recordId+':'+chunk.part;
      if(seen.has(key) || (search?.vectors.length && !validVector(chunk.embedding,search.vectors[0].length)))
        throw new HttpError(503,'Invalid passage index. Reindex the affected file.');
      seen.add(key);
      counts.set(recordId, 1 + (counts.get(recordId) ?? 0));
      passages.push({ recordId, kind: 'document', title: chunk.title, part: chunk.part,
        text: chunk.text,
        ...(queries ? {similarity:new Map(queries.map(({vector,norm})=>[vector,measuredCosine(vector,chunk.embedding,norm)]))} : {embedding:chunk.embedding}),
        passageId: String(chunk._id),
        ...(chunk.section && {section:chunk.section}),
        ...(chunk.page != null ? { page: chunk.page } : {}),
      });
    }
    // A reader can have captured the old pointer just before the old chunks were retired.
    const incomplete = docs.filter(doc => counts.get(String(doc._id)) !== doc.parts);
    if (incomplete.length) {
      const latest = await Document.find({ ...eligible, _id: { $in: incomplete.map(doc => doc._id) } })
        .select('_id activeRevision').lean();
      if (latest.length !== incomplete.length || latest.some(doc => (doc.activeRevision ?? null) !== active.get(String(doc._id)))) {
        if (!retries) throw new HttpError(503, 'The knowledge index changed during retrieval. Try again.');
        return this.documents(role, strategy, ids, retries - 1, spaceId, search);
      }
    }
    if(incomplete.length) throw new HttpError(503, 'Incomplete index. Reindex the affected file before searching.');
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
      onStage?: (stage: 'embedding' | 'retrieval') => void, components: string[] = [], spaceId?: string, fileId?: string, onRank?: (ms:number)=>void): Promise<Evidence[]> {
    signal?.throwIfAborted();
    let passages = spaceId ? [] as Passage[]
      : role === 'guest' ? await this.visitorPassages(signal)
      : corpus === 'incidents' ? [] : await this.documents(role, strategy);
    const needsVector = strategy !== 'keyword';

    const resolved = spaceId || role === 'guest' || corpus === 'documents' ? [] : await Incident.find({
      status: 'Resolved', resolution: { $nin: ['', null] },
    }).sort({ updatedAt: -1 }).limit(50).lean();
    signal?.throwIfAborted();
    if (!spaceId && !passages.length && !resolved.length) return [];
    // Contrast the two subjects independently in the existing embedding batch.
    // Keep the complete question for joint ranking and final verification.
    const contrast = spaceId && !components.length && strategy === 'hybrid' &&
      /^contrast (.+?) with (.+?)\??$/i.exec(query.trim());
    if (contrast) components = contrast.slice(1);
    let vector: number[] = [];
    let componentVectors: number[][] = [];
    if (needsVector) {
      onStage?.('embedding');
      const embeddingStart = performance.now();
      [vector, ...componentVectors] = await this.ai.embed([query, ...components], signal);
      onEmbedding?.(performance.now() - embeddingStart);
      onStage?.('retrieval');
    }
    if(spaceId) passages=await this.documents(role,strategy,fileId?[fileId]:undefined,2,spaceId,
      {vectors:needsVector?[vector,...componentVectors]:[],signal});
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
    const rankStart=performance.now();
    const ranked = spaceId && strategy==='hybrid'
      ? hierarchy(query,vector,passages,this.topK)
      : rank(query, vector, passages, this.topK, strategy);
    // Preserve literal identifiers (e.g. DNS names, dotted versions and log codes)
    // even when the general runbook tokenizer discards punctuation or short words.
    if (spaceId && strategy === 'keyword') {
      const literal = query.trim().toLowerCase();
      const exact = passages.filter(passage => passage.text.toLowerCase().includes(literal)
        || passage.title.toLowerCase().includes(literal));
      ranked.unshift(...exact.slice(0, this.topK).map(passage =>
        ({ ...passage, keyword: 1, score: 1, semantic: null })));
    }
    const byPart = components.flatMap((part, i) => {
      const sized = contrast && /\b(?:size|length|capacity)\b/i.test(part);
      const hits = rank(part, componentVectors[i] ?? [], passages, sized ? 12 : 1,
        strategy, { ...defaultRelevance, lexicalRerank: 0.25 });
      // A mention of a size without its value cannot support a comparison.
      // Prefer a measured passage in the same record, without dropping the
      // ordinary hybrid results from the remaining slots.
      const measured = sized && hits.find(p=>p.recordId===hits[0].recordId &&
        !/^\s*(?:\/\/|\x60\x60\x60)/m.test(p.text) &&
        /\b\d+(?:\.\d+)?\s*(?:[kmgt]i?b|bytes?|bits?|mm|cm|meters?|liters?)\b/i.test(p.text));
      return measured ? [measured] : hits.slice(0,1);
    });
    const selected = new Map<string, typeof ranked[number]>();
    for (const passage of [...byPart, ...ranked]) {
      const key = passage.passageId ?? `${passage.kind}:${passage.recordId}:${passage.part}`;
      if (!selected.has(key)) selected.set(key, passage);
    }
    const shortlist = [...selected.values()].slice(0, this.topK);
    // Preserve date provenance on split PDF pages without displacing a hit.
    // Only the original header is exposed, with its own passage ID.
    if (spaceId && strategy==='hybrid' && /\b(?:compare|between)\b/i.test(query) && /\b(?:19|20)\d\d\b/.test(query)) {
      for (const hit of shortlist.slice()) {
        if (!hit.page || /\b(?:19|20)\d\d\b/.test(hit.text)) continue;
        const parent = passages.find(p=>p.recordId===hit.recordId && p.page===hit.page &&
          p.part===hit.part-1 && /^For release [^\n]{1,90}\b(?:19|20)\d\d\s*$/im.test(p.text.split('\n')[0]));
        if (!parent || shortlist.some(p=>p.passageId===parent.passageId)) continue;
        const text=parent.text.split('\n')[0];
        if(query.includes(text.trim().slice(-4))) shortlist.push({...parent,text,keyword:0,semantic:null,score:0});
      }
    }
    onRank?.(performance.now()-rankStart);
    return shortlist.map(({ embedding: _embedding, similarity:_similarity, ...source }, index) => ({
      ...source, id: index + 1,
    }));
  }
}
