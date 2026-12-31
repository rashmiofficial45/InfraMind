import type { Evidence, Role, Strategy } from '../shared/contracts.js';
import { HttpError } from './config.js';
import { complexDemoPassages } from './demo-corpus.js';
import { runbooks } from './samples.js';
import { visibleDocuments } from './knowledge.js';
import { Chunk as TeamChunk, Document as TeamDocument, SpaceChunk, SpaceFile, Incident } from './models.js';
import type { Ollama } from './ollama.js';
import { hierarchy } from './document-tree.js';
import type { EmbeddingCache } from './embedding-cache.js';
import { measuredCosine, measuredCosineWithNorms, squaredNorm, defaultRelevance, rank, validVector } from './rag.js';
import type { Passage } from './rag.js';

export interface CacheOutcome {
  hits: number;
  misses: number;
  coalesced: number;
}

export class Retrieval {
  constructor(private ai: Ollama, private model: string, private topK = 4, private embedCache?: EmbeddingCache) {}

  private samples?: Passage[];
  private samplesLoading?: Promise<Passage[]>;

  private async visitorPassages(signal?: AbortSignal) {
    if (!this.samples) {
      if (!this.samplesLoading) {
        const catalog: Passage[] = [
          ...runbooks.map(({ key, title, text }): Passage => ({
            recordId: key, passageId: key, kind: 'document', title, part: 1, text,
          })),
          ...complexDemoPassages,
        ];
        this.samplesLoading = this.ai.embed(catalog.map(book => book.title + ' ' + book.text))
          .then(vectors => {
            this.samples = catalog.map((book, i) => ({
              ...book, embedding: vectors[i], embeddingNorm: squaredNorm(vectors[i]),
            }));
            return this.samples;
          })
          .finally(() => { this.samplesLoading = undefined; });
      }
      await this.samplesLoading;
      signal?.throwIfAborted();
    }
    // Callers may reorder the array. The cached passage objects remain shared.
    return this.samples!.slice();
  }

  private async documents(role: Role, strategy: Strategy, ids?: string[], retries = 2, spaceId?: string, search?: {vectors:number[][]; signal?:AbortSignal}): Promise<Passage[]> {
    const Document = spaceId ? SpaceFile : TeamDocument;
    const Chunk = spaceId ? SpaceChunk : TeamChunk;
    const needsVector = strategy !== 'keyword';
    // Vector coordinates are meaningful only within the same embedding model. Literal search can
    // still use the text while an older index awaits migration.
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
    // Fetch one passage beyond the budget so an oversized collection fails explicitly instead of
    // returning a ranking over a silently truncated subset.
    const chunks = Chunk.find({
      documentId: { $in: docs.map(doc => doc._id) }, ...(needsVector ? { embeddingModel: this.model } : {}),
      $or: [
        ...(revisions.length ? [{ revision: { $in: revisions } }] : []),
        ...(legacy.length ? [{ revision: null, documentId: { $in: legacy } }] : []),
      ],
    }).select('documentId revision title part page section text' + (needsVector ? ' embedding embeddingNorm' : '')).limit(spaceId ? 12001 : 5001).lean().cursor({batchSize:96});
    const active = new Map(docs.map(doc => [String(doc._id), doc.activeRevision ?? null]));
    const counts = new Map<string, number>();
    const passages:Passage[]=[];
    const seen=new Set<string>();
    let processed = 0;
    for await (const chunk of chunks) {
      search?.signal?.throwIfAborted();
      // Yield cooperatively during large scans so active SSE streams and probes stay responsive.
      if (++processed % 256 === 0) await new Promise<void>(resolve => setImmediate(resolve));
      if(passages.length >= (spaceId ? 12000 : 5000)) throw new HttpError(422, 'The selected collection exceeds its passage budget.');
      const recordId = String(chunk.documentId);
      // The query matches sets of document IDs and revisions independently. Verify the pair before
      // accepting a passage into this snapshot.
      if (active.get(recordId) !== (chunk.revision ?? null)) continue;
      const key = recordId+':'+chunk.part;
      const storedNorm = typeof chunk.embeddingNorm === 'number' && Number.isFinite(chunk.embeddingNorm) && chunk.embeddingNorm > 0
        ? chunk.embeddingNorm : undefined;
      if(seen.has(key) || (search?.vectors.length && !validVector(chunk.embedding,search.vectors[0].length)))
        throw new HttpError(503,'Invalid passage index. Reindex the affected file.');
      seen.add(key);
      counts.set(recordId, 1 + (counts.get(recordId) ?? 0));
      const chunkNorm = needsVector ? (storedNorm ?? (validVector(chunk.embedding) ? squaredNorm(chunk.embedding) : undefined)) : undefined;
      passages.push({ recordId, kind: 'document', title: chunk.title, part: chunk.part,
        text: chunk.text,
        ...(queries ? {similarity:new Map(queries.map(({vector,norm})=>[
          vector,
          chunkNorm !== undefined
            ? measuredCosineWithNorms(vector, chunk.embedding, norm, chunkNorm)
            : measuredCosine(vector, chunk.embedding, norm),
        ]))} : {embedding:chunk.embedding, ...(chunkNorm !== undefined ? { embeddingNorm: chunkNorm } : {})}),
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
    // Rank the entire comparison against one snapshot so a concurrent rebuild cannot change the
    // corpus between queries.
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
      onStage?: (stage: 'embedding' | 'retrieval') => void, components: string[] = [], spaceId?: string, fileId?: string,
      onRank?: (ms:number)=>void, onCache?: (cache: CacheOutcome) => void): Promise<Evidence[]> {
    signal?.throwIfAborted();
    const needsVector = strategy !== 'keyword';
    // Run independent document and resolved-incident reads concurrently for team chats.
    const loadPassages = spaceId ? Promise.resolve([] as Passage[])
      : role === 'guest' ? this.visitorPassages(signal)
      : corpus === 'incidents' ? Promise.resolve([] as Passage[]) : this.documents(role, strategy);
    const loadResolved = spaceId || role === 'guest' || corpus === 'documents' ? Promise.resolve([])
      : Incident.find({
          status: 'Resolved', resolution: { $nin: ['', null] },
        }).select('_id title description resolution updatedAt' + (needsVector ? ' embedding embeddingModel' : '')).sort({ updatedAt: -1 }).limit(50).lean();
    let [passages, resolved] = await Promise.all([loadPassages, loadResolved]);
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
      const cacheScope = spaceId ? `space:${spaceId}` : role === 'guest' ? 'demo' : `team:${role}`;
      const inputs = [query, ...components];
      if (this.embedCache) {
        const cached = await this.embedCache.getOrLoadMany(
          inputs,
          { model: this.model, scope: cacheScope, signal },
          (missing, batchSignal) => this.ai.embed(missing, batchSignal),
        );
        [vector, ...componentVectors] = cached.vectors;
        onCache?.({ hits: cached.hits, misses: cached.misses, coalesced: cached.coalesced });
      } else {
        [vector, ...componentVectors] = await this.ai.embed(inputs, signal);
      }
      onEmbedding?.(performance.now() - embeddingStart);
      onStage?.('retrieval');
    }
    // Private collections can be large. Pass the query vectors into the cursor loop so it can
    // retain scores and release each batch of embeddings.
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
        const texts = batch.map(({ passage }) => passage.title + ' ' + passage.text);
        const vectors = this.embedCache
          ? (await this.embedCache.getOrLoadMany(
              texts,
              { model: this.model, scope: 'team:incidents', signal },
              (miss, batchSignal) => this.ai.embed(miss, batchSignal),
            )).vectors
          : await this.ai.embed(texts, signal);
        onStage?.('retrieval');
        signal?.throwIfAborted();
        await Promise.all(batch.map(async ({ item, passage }, index) => {
          if (!validVector(vectors[index], vector.length)) return;
          passage.embedding = vectors[index];
          // Cache the vector only if the incident is unchanged. A cache fill must also leave
          // updatedAt intact because it determines which incidents are recent.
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
    // For single-document queries (one named file, or the tagged file) against a small split document
    // (e.g., prose part + table part on the same page), append missing sibling chunks already in memory
    // so deterministic checks and table guards see the complete document without displacing any hit.
    if (spaceId && strategy === 'hybrid' && (fileId || !/\b(?:compare|contrast|versus|vs|between|both)\b/i.test(query))) {
      const genericTitle = /^(?:guide|manual|policy|overview|notes|procedure|runbook|checklist|report|system|service|server|summary|index|readme|table|status)$/i;
      // A tag already names the only searched file.
      const namedRecords = new Set<string>(fileId ? [fileId] : []);
      if (!fileId) for (const passage of passages) {
        const name = passage.title.replace(/\.[^.]+$/, '').trim();
        if (/^[A-Z][a-z]{2,}$/.test(name) && !genericTitle.test(name) && new RegExp(`\\b${name}\\b`).test(query)) {
          namedRecords.add(passage.recordId);
        }
      }
      if (namedRecords.size === 1) {
        const [targetRecord] = namedRecords;
        if (shortlist.some(hit => hit.recordId === targetRecord)) {
          const allSiblings = passages.filter(p => p.recordId === targetRecord).sort((a, b) => a.part - b.part);
          const totalChars = allSiblings.reduce((sum, p) => sum + p.text.length, 0);
          if (allSiblings.length <= 3 && totalChars <= 2400) {
            const wantsTable = /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|q[1-4]|how many|how much|table|count|total|sum|average|difference|change|more|fewer|less|(?:19|20)\d\d)\b/i.test(query);
            for (const sib of allSiblings) {
              const sibKey = sib.passageId ?? `${sib.kind}:${sib.recordId}:${sib.part}`;
              const isTableChunk = /\|[ \t]*:?-{3,}:?[ \t]*\|/.test(sib.text);
              if (isTableChunk && !wantsTable) continue;
              if (!shortlist.some(h => (h.passageId ?? `${h.kind}:${h.recordId}:${h.part}`) === sibKey)) {
                shortlist.push({ ...sib, keyword: 0, semantic: null, score: 0 });
              }
            }
          }
        }
      }
    }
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
