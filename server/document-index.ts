import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { getDocumentProxy } from 'unpdf';
import { HttpError } from './config.js';
import { pageStream } from './pdf-layout.js';
import { pdfOcr } from './pdf-ocr.js';
import { structurePages, type IndexedBlock } from './document-tree.js';

export const currentIndexVersion = 4;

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
  // Keep structured text as supplied. Parsing and serializing JSON or CSV could change whitespace,
  // quoting and the passages readers see.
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

// Include the parser kind in the digest because identical bytes can yield different passages when
// interpreted as text and as a PDF.
export function sourceDigest(source: DocumentSource) {
  return createHash('sha256').update(source.kind).update('\0').update(source.bytes).digest('hex');
}

export async function prepareIndex(source: DocumentSource, signal?: AbortSignal): Promise<IndexPlan> {
  signal?.throwIfAborted();
  let plan: IndexPlan;
  if (source.kind === 'text') {
    let content: string;
    // Reject malformed UTF-8 before a replacement character can silently change an identifier or a
    // value in the evidence.
    try { content = new TextDecoder('utf-8', { fatal: true }).decode(source.bytes); }
    catch { throw new HttpError(400, 'Text uploads must use UTF-8 encoding.'); }
    if (content.length > 500_000) throw new HttpError(413, 'Extracted text exceeds 500,000 characters.');
    plan = { chunks: structurePages([{text:content}]) };
  } else {
    try {
      const pdf = await getDocumentProxy(new Uint8Array(source.bytes), { useWasm: false });
      try {
        if (pdf.numPages > 750) throw new HttpError(413, 'PDFs may contain up to 750 pages.');
        signal?.throwIfAborted();
        const ocr = pdfOcr(source.bytes);
        // Materialize only bounded passage text, never the whole PDF layout.
        const path: string[] = [];
        let characters = 0;
        plan = { chunks: [], pages: pdf.numPages, ocrEnabled: Boolean(ocr), ocrPages: 0, unindexedPages: [] };
        for await (const page of pageStream(pdf, { signal, ocr })) {
          // Yield to the event loop between pages so CPU-heavy PDF extraction never starves BullMQ job lock renewals.
          await new Promise<void>(resolve => setImmediate(resolve));
          characters += page.text.length;
          if (characters > 3_000_000) throw new HttpError(413, 'PDF exceeds 3 million extracted characters. Split it by chapter.');
          if(page.mode === 'ocr') plan.ocrPages!++;
          // Carry the heading path across page breaks, but chunk one page at a time so each
          // passage has an unambiguous page number.
          const batch = structurePages([page], path);
          if(!batch.length) plan.unindexedPages!.push(page.page);
          if (plan.chunks.length + batch.length > 12000) throw new HttpError(413,'Split this PDF into smaller sections (12,000 passage space budget).');
          for(const item of batch) plan.chunks.push(item);
        }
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
  if (plan.chunks.length > 12000) throw new HttpError(413, 'Document exceeds the 12,000-chunk limit.');
  return plan;
}
