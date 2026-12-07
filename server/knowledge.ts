import { extname } from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import { getDocumentProxy, extractText } from 'unpdf';
import { z } from 'zod';
import type { Role, Visibility } from '../shared/contracts.js';
import { account, allow, throttle } from './auth.js';
import { HttpError, objectId, parse } from './config.js';
import { Chunk, Document } from './models.js';
import type { Ollama } from './ollama.js';
import { chunkText } from './rag.js';
import { runbooks } from './samples.js';

export function visibleDocuments(role: Role) {
  return role === 'admin' ? {} : { visibility: { $ne: 'admin' } };
}

const docInput = z.object({
  title: z.string().trim().max(160).optional(),
  text: z.string().max(500_000).optional(),
  visibility: z.enum(['workspace', 'admin']).default('workspace'),
});
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 3, fieldSize: 2_000_000, parts: 5 },
});

async function extractFile(file: Express.Multer.File) {
  switch (extname(file.originalname).toLowerCase()) {
    case '.txt':
    case '.md': {
      try { return new TextDecoder('utf-8', { fatal: true }).decode(file.buffer); }
      catch { throw new HttpError(400, 'Text uploads must use UTF-8 encoding.'); }
    }
    case '.pdf': {
      try {
        const pdf = await getDocumentProxy(new Uint8Array(file.buffer), { useWasm: false });
        try {
          if (pdf.numPages > 100) throw new HttpError(413, 'PDFs may contain up to 100 pages.');
          return (await extractText(pdf, { mergePages: true })).text;
        } finally { await pdf.loadingTask.destroy(); }
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, 'Could not read the PDF. Upload a text-based, unencrypted PDF.');
      }
    }
    default: throw new HttpError(400, 'Upload a PDF, Markdown, or TXT file.');
  }
}

export async function reconcileDocuments() {
  for await (const doc of Document.find({ status: { $in: ['indexing', 'deleting'] } }).select('_id').cursor()) {
    await Chunk.deleteMany({ documentId: doc._id });
    await Document.deleteOne({ _id: doc._id });
  }
}

export function knowledgeRoutes(ai: Ollama, embeddingModel: string) {
  const router = Router();

  async function ingest(title: string, text: string, visibility: Visibility, sampleKey?: string) {
    if (text.length > 500_000) throw new HttpError(413, 'Extracted text exceeds 500,000 characters.');
    const parts = chunkText(text);
    if (!parts.length) throw new HttpError(400, 'No extractable text found.');
    if (parts.length > 200) throw new HttpError(413, 'Document exceeds the 200-chunk limit.');
    const doc = await Document.create({
      title, parts: parts.length, status: 'indexing', embeddingModel, visibility, sampleKey,
    });
    try {
      let dimensions: number | undefined;
      for (let i = 0; i < parts.length; i += 8) {
        const batch = parts.slice(i, i + 8);
        const vectors = await ai.embed(batch);
        dimensions ??= vectors[0].length;
        if (vectors[0].length !== dimensions) throw new HttpError(502, 'Ollama changed embedding dimensions during indexing.');
        await Chunk.insertMany(batch.map((part, index) => ({
          documentId: doc._id, title, text: part, part: i + index + 1, embedding: vectors[index], embeddingModel,
        })));
      }
      doc.status = 'ready';
      await doc.save();
      return doc;
    } catch (error) {
      await Chunk.deleteMany({ documentId: doc._id });
      await Document.deleteOne({ _id: doc._id });
      throw error;
    }
  }

  router.get('/', async (req, res) => {
    res.json(await Document.find({ status: 'ready', ...visibleDocuments(account(req).role) })
      .select('title parts createdAt embeddingModel visibility').sort({ createdAt: -1 }).lean());
  });

  const writes = throttle(20, 'Document request limit reached. Try again in a minute.');
  router.post('/', allow('admin', 'operator'), writes, upload.single('file'), async (req, res) => {
    const { title, text, visibility } = parse(docInput, req.body ?? {});
    if (visibility === 'admin' && account(req).role !== 'admin') throw new HttpError(403, 'Administrator access is required.');
    if (!req.file && !text?.trim()) throw new HttpError(400, 'Upload a file or paste text.');
    await ai.exclusive(async () => {
      const content = req.file ? await extractFile(req.file) : text!;
      const label = title || req.file?.originalname.trim().slice(0, 160) || 'Untitled runbook';
      const result = await ingest(label, content, visibility);
      res.status(201).json(result);
    });
  });

  router.post('/samples', allow('admin', 'operator'), writes, async (_req, res) => {
    const indexed = await ai.exclusive(async () => {
      let added = 0;
      for (const sample of runbooks) {
        const existing = await Document.exists({
          status: 'ready', embeddingModel, visibility: { $ne: 'admin' },
          $or: [{ sampleKey: sample.key }, { title: sample.title, sampleKey: { $exists: false } }],
        });
        if (existing) continue;
        await ingest(sample.title, sample.text, 'workspace', sample.key);
        added++;
      }
      return added;
    });
    res.json({ indexed });
  });

  router.delete('/:id', allow('admin', 'operator'), writes, async (req, res) => {
    const id = parse(objectId, req.params.id);
    await ai.exclusive(async () => {
      const filter = { _id: id, ...visibleDocuments(account(req).role) };
      const doc = await Document.findOneAndUpdate(filter, { status: 'deleting' });
      if (!doc) throw new HttpError(404, 'Document not found.');
      await Chunk.deleteMany({ documentId: doc._id });
      await Document.deleteOne(filter);
    });
    res.sendStatus(204);
  });

  return router;
}
