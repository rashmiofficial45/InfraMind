import { spawn } from 'node:child_process';

export type PdfOcr = (page: number, signal?: AbortSignal) => Promise<string>;

const maximumPages = 4;
const documentMs = 45_000;
const pageMs = 18_000;

function filter(command: 'pdftoppm' | 'tesseract', args: string[], input: Uint8Array,
  maximumBytes: number, signal: AbortSignal) {
  return new Promise<Buffer>((resolve, reject) => {
    signal.throwIfAborted();
    // Input and output stay on pipes. The subprocess receives no application credentials or PDF-derived arguments.
    const child = spawn(command, args, {
      stdio: ['pipe', 'pipe', 'ignore'], signal, killSignal: 'SIGKILL', windowsHide: true,
      env: { PATH: process.env.PATH, LANG: 'C', OMP_THREAD_LIMIT: '1', TESSDATA_PREFIX: process.env.TESSDATA_PREFIX },
    });
    const output: Buffer[] = [];
    let bytes = 0;
    let tooLarge = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (tooLarge) return;
      bytes += chunk.length;
      if (bytes > maximumBytes) {
        tooLarge = true;
        child.kill('SIGKILL');
      } else output.push(chunk);
    });
    // The child can close its input after a parser error, cancellation, or a missing binary.
    child.stdin.on('error', () => undefined);
    child.on('error', () => reject(new Error('The local OCR tool did not start or was interrupted.')));
    child.once('close', code => {
      if (code === 0 && !tooLarge) resolve(Buffer.concat(output, bytes));
      else reject(new Error('The local OCR tool could not process this page.'));
    });
    child.stdin.end(input);
  });
}

export function pdfOcrEnabled() {
  return process.env.PDF_OCR_ENABLED === '1';
}

/** Build an optional, bounded callback. No process starts unless a page needs OCR. */
export function pdfOcr(bytes: Uint8Array): PdfOcr | undefined {
  if (!pdfOcrEnabled()) return undefined;
  let attempted = 0;
  let deadline = 0;
  return async (page, signal) => {
    if (!Number.isSafeInteger(page) || page < 1 || page > 750 || attempted >= maximumPages) {
      throw new Error('The document OCR page budget was exceeded.');
    }
    signal?.throwIfAborted();
    // Count failures against the page budget too. Start the shared deadline on the first OCR
    // attempt so a long native-text preamble does not consume it.
    attempted++;
    deadline ||= performance.now() + documentMs;
    const remaining = Math.round(deadline - performance.now());
    if (remaining < 1) throw new Error('The document OCR time budget was exceeded.');
    const timeout = AbortSignal.timeout(Math.min(remaining, pageMs));
    const cancellation = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const number = String(page);
    // A square bound limits the maximum decoded image to 1800 × 1800 pixels, even on oversized pages.
    const raster = await filter('pdftoppm', ['-q', '-f', number, '-l', number, '-singlefile', '-hide-annotations',
      '-scale-to', '1800', '-gray', '-'], bytes, 3_300_000, cancellation);
    const text = await filter('tesseract', ['stdin', 'stdout', '-l', 'eng', '--psm', '3'], raster, 160_000, cancellation);
    return text.toString('utf8').replace(/\r\n?/g, '\n').replace(/\f/g, '\n').trim();
  };
}
