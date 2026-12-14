// Parse the public financial statement only, using the candidate layout module.
import { getDocumentProxy } from 'unpdf';
import { readFileSync } from 'node:fs';
import { extractPdfPages } from '../dist-server/server/pdf-layout.js';
const pdf = await getDocumentProxy(new Uint8Array(readFileSync('/pdf/apple.pdf')), { useWasm: false });
try {
  for (const { text, page } of await extractPdfPages(pdf)) {
    const rows = text.split('\n').filter((l) => l.startsWith('| '));
    console.log(
      JSON.stringify({
        page,
        rows: rows.length,
        headers: rows[0],
        sales: rows.find((r) => /total net sales/i.test(r)),
      }),
    );
  }
} finally {
  await pdf.loadingTask.destroy();
}
