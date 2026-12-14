import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { getDocumentProxy } from 'unpdf';
import { HttpError } from './config.js';
import { extractPdfPages } from './pdf-layout.js';
import { pdfOcr } from './pdf-ocr.js';
import { structurePages, type IndexedBlock } from './document-tree.js';

export const currentIndexVersion = 2;

export interface DocumentSource {
  kind: 'text' | 'pdf';
  bytes: Buffer;
}

export interface IndexPlan {
  chunks: IndexedBlock[];
  pages?: number;
  ocrPages?: number;
  ocrEnabled?: boolean;
  unindexedPages?: number[];
}

export function textSource(text: string): DocumentSource {
  return { kind: 'text', bytes: Buffer.from(text, 'utf8') };
}

export function fileSource(file: Express.Multer.File): DocumentSource {
  switch (extname(file.originalname).toLowerCase()) {
    case '.json':
    case '.csv':
    case '.log':
    case '.txt':
    case '.md': return { kind: 'text', bytes: file.buffer };
    case '.pdf':
      if (!file.buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
        throw new HttpError(400, 'The uploaded file does not have a valid PDF header.');
      }
      return { kind: 'pdf', bytes: file.buffer };
    default: throw new HttpError(400, 'Upload a PDF, Markdown, TXT, CSV, LOG or JSON file.');
  }
}

export function sourceDigest(source: DocumentSource) {
  return createHash('sha256').update(source.kind).update('\0').update(source.bytes).digest('hex');
}

export async function prepareIndex(source: DocumentSource, signal?: AbortSignal): Promise<IndexPlan> {
  signal?.throwIfAborted();
  let plan: IndexPlan;
  if (source.kind === 'text') {
    let content: string;
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(source.bytes); }
    catch { throw new HttpError(400, 'Text uploads must use UTF-8 encoding.'); }
    if (content.length > 500_000) throw new HttpError(413, 'Extracted text exceeds 500,000 characters.');
    plan = { chunks: structurePages([{text:content}]) };
  } else {
    try {
      const pdf = await getDocumentProxy(new Uint8Array(source.bytes), { useWasm: false });
      try {
        if (pdf.numPages > 250) throw new HttpError(413, 'PDFs may contain up to 250 pages.');
        signal?.throwIfAborted();
        const ocr = pdfOcr(source.bytes);
        const pages = await extractPdfPages(pdf, { signal, ocr });
        if (pages.reduce((size, page) => size + page.text.length, 0) > 500_000) {
          throw new HttpError(413, 'Extracted text exceeds 500,000 characters.');
        }
        plan = {
          chunks: structurePages(pages),
          pages: pdf.numPages,
          ocrEnabled: Boolean(ocr),
          ocrPages: pages.filter(page => page.mode === 'ocr').length,
          unindexedPages: pages.filter(page => page.mode === 'unreadable').map(page => page.page),
        };
      } finally { await pdf.loadingTask.destroy(); }
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, 'Could not read the PDF. Upload an unencrypted, readable PDF.');
    }
  }
  signal?.throwIfAborted();
  if (!plan.chunks.length) {
    if (source.kind === 'pdf') throw new HttpError(422, 'The PDF contains no usable text. Upload a searchable copy or enable OCR on the server.');
    throw new HttpError(400, 'No extractable text found.');
  }
  if (plan.chunks.length > 600) throw new HttpError(413, 'Document exceeds the 600-chunk limit.');
  return plan;
}
