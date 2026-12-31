import test from 'node:test';
import assert from 'node:assert/strict';
import { getDocumentProxy } from 'unpdf';
import { extractPdfPages, extractPdfRunbook } from './pdf-layout.js';

function makePdfPages(pages: { commands: string; rotate?: number }[]) {
  const references = pages.map((_, index) => `${6 + index * 2} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${references}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
    ...pages.flatMap(({ commands, rotate = 0 }, index) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Rotate ${rotate} /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R >> >> /Contents ${7 + index * 2} 0 R >>`,
      `<< /Length ${Buffer.byteLength(commands)} >>\nstream\n${commands}\nendstream`,
    ]),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((value, index) => {
    const offset = Buffer.byteLength(pdf);
    pdf += `${index + 1} 0 obj\n${value}\nendobj\n`;
    return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(pdf));
}

function line(text: string, x: number, y: number, font = 'F1', size = 11) {
  return `BT /${font} ${size} Tf ${x} ${y} Td (${text}) Tj ET`;
}

async function extract(commands: string[]) {
  const pdf = await getDocumentProxy(makePdfPages([{ commands: commands.join('\n') }]), { useWasm: false });
  try { return await extractPdfRunbook(pdf); }
  finally { await pdf.loadingTask.destroy(); }
}

test('PDF text coordinates preserve headings, aligned table cells, drawn checkboxes, bullets, and code', async () => {
  const result = await extract([
    line('Service recovery', 52, 745, 'F2', 22),
    line('Compare these thresholds before beginning the recovery.', 52, 712),
    line('Thresholds', 52, 676, 'F2', 13),
    line('Level', 60, 650, 'F2', 10), line('Value', 238, 650, 'F2', 10),
    line('Warning', 60, 623, 'F1', 10), line('76 percent', 238, 623, 'F1', 10),
    line('Critical', 60, 596, 'F1', 10), line('91 percent | alert', 238, 596, 'F1', 10),
    line('Recovery checklist', 52, 556, 'F2', 13),
    'q 1 0 0 1 55 531 cm 0 0 8 8 re S Q', line('Record the current threshold.', 74, 529),
    'q 1 0 0 1 55 509 cm 0 0 8 8 re S Q', line('Notify the support desk.', 74, 507),
    line('Files to inspect', 52, 468, 'F2', 13),
    line('\\225', 52, 445), line('Current report', 74, 445),
    line('\\225', 52, 423), line('Archived report', 74, 423),
    line('Read-only check', 52, 382, 'F2', 13),
    line('df -h', 52, 357, 'F3', 10), line('du -sh /var/log', 52, 342, 'F3', 10),
  ]);
  assert.match(result, /^# Service recovery\n\nCompare these thresholds before beginning the recovery\./);
  assert.match(result, /## Thresholds\n\n\| Level \| Value \|\n\| --- \| --- \|\n\| Warning \| 76 percent \|\n\| Critical \| 91 percent \\\| alert \|/);
  assert.match(result, /## Recovery checklist\n\n- \[ \] Record the current threshold\.\n- \[ \] Notify the support desk\./);
  assert.match(result, /## Files to inspect\n\n- Current report\n- Archived report/);
  assert.match(result, /## Read-only check\n\n```\ndf -h\ndu -sh \/var\/log\n```/);
});

test('aligned prose paragraphs read down one column before the next', async () => {
  const result = await extract([
    line('Left column opens with the first procedure.', 54, 700, 'F1', 9),
    line('Right column opens with the later procedure.', 325, 700, 'F1', 9),
    line('The left column continues with another step.', 54, 685, 'F1', 9),
    line('The right column continues with another step.', 325, 685, 'F1', 9),
    line('The left column closes before the second.', 54, 670, 'F1', 9),
    line('The right column closes after the first.', 325, 670, 'F1', 9),
  ]);
  assert.match(result, /Left column opens[\s\S]*left column closes[\s\S]*Right column opens[\s\S]*right column closes/);
  assert.doesNotMatch(result, /\| ---/);
});

test('a PDF nested checklist stays under its parent numbered item', async () => {
  const result = await extract([
    line('Validation procedure', 52, 720, 'F2', 17),
    line('1. Inspect the inventory.', 52, 690),
    line('[x] Confirm the application name.', 79, 670),
    line('[ ] Confirm the support owner.', 79, 650),
    line('2. Record the review.', 52, 630),
  ]);
  assert.match(result, /1\. Inspect the inventory\.\n {3}- \[x\] Confirm the application name\.\n {3}- \[ \] Confirm the support owner\.\n2\. Record the review\./);
});

test('uniform quarter-turn text and page rotation metadata keep table and heading structure', async () => {
  const contents = [
    line('Retention matrix', 52, 698, 'F2', 22),
    line('Group', 52, 653, 'F2'), line('Retention', 250, 653, 'F2'),
    line('Operations', 52, 630), line('60 days', 250, 630),
    line('Support', 52, 607), line('30 days', 250, 607),
  ].join('\n');
  const pdf = await getDocumentProxy(makePdfPages([
    { commands: contents, rotate: 90 },
    { commands: `q 0 1 -1 0 730 0 cm\n${contents}\nQ`, rotate: 270 },
  ]), { useWasm: false });
  try {
    const pages = await extractPdfPages(pdf);
    assert.deepEqual(pages.map(page => [page.page, page.mode]), [[1, 'text'], [2, 'text']]);
    assert.equal(pages[0].text, pages[1].text);
    assert.match(pages[1].text, /^# Retention matrix\n\n\| Group \| Retention \|/);
  } finally { await pdf.loadingTask.destroy(); }
});

test('mixed PDFs use OCR only on pages without usable text and preserve source page numbers', async () => {
  const raster = 'q 40 0 0 40 20 20 cm BI /W 1 /H 1 /CS /G /BPC 8 /F /AHx ID ff> EI Q';
  const pdf = await getDocumentProxy(makePdfPages([
    { commands: line('This page has a real text layer.', 52, 710) },
    { commands: raster }, { commands: '' },
  ]), { useWasm: false });
  const scanned: number[] = [];
  try {
    const pages = await extractPdfPages(pdf, {
      ocr: async page => {
        scanned.push(page);
        if (page === 2) return 'OCR recovered the scanned service note.';
        throw new Error('Private parser details must not be returned.');
      },
    });
    assert.deepEqual(scanned, [2, 3]);
    assert.deepEqual(pages, [
      { page: 1, text: 'This page has a real text layer.', mode: 'text' },
      { page: 2, text: 'OCR recovered the scanned service note.', mode: 'ocr' },
      { page: 3, text: '', mode: 'unreadable', warning: 'ocr-failed' },
    ]);
    const withoutOcr = await extractPdfPages(pdf);
    assert.deepEqual(withoutOcr[1], { page: 2, text: '', mode: 'unreadable', warning: 'no-text-layer' });
    const signal = AbortSignal.abort();
    await assert.rejects(extractPdfPages(pdf, { signal }), { name: 'AbortError' });
  } finally { await pdf.loadingTask.destroy(); }
});

test('an aligned prose layout with no independent table or checkbox evidence remains prose', async () => {
  const result = await extract([
    line('This page contains two columns of prose.', 52, 720),
    line('Left column sentence A.', 52, 674), line('Right column sentence A.', 310, 674),
    line('Left column sentence B.', 52, 655), line('Right column sentence B.', 310, 655),
    line('Left column sentence C.', 52, 636), line('Right column sentence C.', 310, 636),
    line('Try the primary region.', 68, 605), line('Compare the secondary region.', 68, 582),
  ]);
  assert.doesNotMatch(result, /\| ---|\[ \]/);
  assert.match(result, /Left column sentence A\./);
  assert.match(result, /Right column sentence C\./);
});

test('parallel prose with bold column headings remains prose when it lacks table rules', async () => {
  const result = await extract([
    line('Read these notes about audit procedures.', 52, 720),
    line('East office', 52, 680, 'F2'), line('West office', 310, 680, 'F2'),
    line('Start the verification after all help desk staff arrive.', 52, 650, 'F1', 9),
    line('Use the notes to select a suitable observation window.', 310, 650, 'F1', 9),
    line('Read each report before updating the shared log.', 52, 625, 'F1', 9),
    line('Capture the system health details in the shared log.', 310, 625, 'F1', 9),
  ]);
  assert.doesNotMatch(result, /\| ---/);
  assert.match(result, /updating the shared log/);
  assert.match(result, /system health details in the shared log/);
});

test('monospaced code preserves measured gaps between spans and literal spaces', async () => {
  const result = await extract([
    line('Print the sample value to verify the console output.', 40, 710),
    line("printf 'alpha", 40, 680, 'F3', 10), line("beta'", 142, 680, 'F3', 10),
    line("echo 'keep  the words'", 52, 664, 'F3', 10),
  ]);
  assert.match(result, /```\nprintf 'alpha {4}beta'\n {2}echo 'keep {2}the words'\n```/);
});

test('wrapped checklist and numbered list items retain their full text', async () => {
  const result = await extract([
    line('Recovery checklist', 52, 745, 'F2', 13),
    'q 1 0 0 1 55 724 cm 0 0 8 8 re S Q', line('Record the current threshold and', 74, 722),
    line('the date of the last alert.', 74, 706),
    'q 1 0 0 1 55 688 cm 0 0 8 8 re S Q', line('Notify the support desk.', 74, 686),
    line('Procedure', 52, 642, 'F2', 13),
    line('1.', 52, 620), line('Check the dashboard for', 74, 620),
    line('new alerts.', 74, 604),
    line('2.', 52, 581), line('Validate the forecast.', 74, 581),
  ]);
  assert.match(result, /- \[ \] Record the current threshold and the date of the last alert\.\n- \[ \] Notify the support desk\./);
  assert.match(result, /1\. Check the dashboard for new alerts\.\n2\. Validate the forecast\./);
});

test('a marked vector box is not mislabeled as an unchecked task', async () => {
  const result = await extract([
    line('Verification checklist', 52, 720, 'F2', 13),
    'q 1 0 0 1 55 698 cm 0 0 8 8 re S 1 4 m 3 2 l 7 6 l S Q',
    line('Retain the marked item as text.', 74, 696),
    line('Secondary checklist', 52, 655, 'F2', 13),
    'q 1 0 0 1 55 634 cm 0 0 8 8 re 1 4 m 3 2 l 7 6 l S Q',
    line('Retain the compound marked item as text.', 74, 632),
    line('Continue with the next stage.', 52, 594),
  ]);
  assert.doesNotMatch(result, /- \[ \] Retain/);
  assert.match(result, /Retain the marked item as text\./);
  assert.match(result, /Retain the compound marked item as text\./);
});

test('split period headers stay attached to right-aligned values and superscript labels', async () => {
  const commands = [
    line('Three Months Ended', 168, 700), line('Six Months Ended', 373, 700),
    ...[170, 270, 370, 470].flatMap((x, i) =>
      [line('March 31,', x - 24, 683), line(String(2025 - i % 2), x - 12, 671)]),
    line('Income', 30, 654), line('1', 70, 657, 'F1', 7),
    ...[170, 270, 370, 470].map((x,i) => line(String(1200+i),x-5,654)),
    line('Costs', 30, 638), ...[170, 270, 370, 470].map((x,i) => line(String(600+i),x,638)),
  ];
  const text = await extract(commands);
  assert.match(text,/Three Months Ended March 31, 2025 .*Six Months Ended March 31, 2025/);
  assert.match(text,/Income\s*1 \| 1200 \| 1201 \| 1202 \| 1203/);
  const sparse = commands.filter(c => !c.includes('(601)'));
  assert.match(await extract(sparse), /Costs \| 600 \|  \| 602 \| 603/);
  assert.doesNotMatch(await extract(commands.slice(0,-1)), /\| ---/);
});

test('a later paint pass restores missing negations and signed quantities in reading order',async()=>{
  const text=await extract([line('Users',50,710),line('delete records.',140,710),
    line('Inventory is',50,690),line('units.',142,690),
    line('must not',87,710,'F2'),line('-12.5',113,690,'F2')]);
  assert.match(text,/Users must not delete records\./);
  assert.match(text,/Inventory is -12\.5 units\./);
});

test('tables drawn cell by cell, with thin bars or without borders are read as tables', async () => {
  const text = (value: string, x: number, y: number) => `BT /F1 11 Tf 1 0 0 1 ${x} ${y} Tm (${value}) Tj ET`;
  const page = (rows: string[][], border: (x: number, y: number) => string) =>
    rows.flatMap((row, i) => row.map((value, j) => border(60 + j * 110, 700 - i * 20) + '\n' + text(value, 66 + j * 110, 706 - i * 20))).join('\n');
  const read = async (commands: string) => {
    const pdf = await getDocumentProxy(makePdfPages([{ commands }]), { useWasm: false });
    try { return await extractPdfRunbook(pdf); } finally { await pdf.loadingTask.destroy(); }
  };
  const boxes = (x: number, y: number) => `.7 w ${x} ${y} 110 20 re S`;
  const bars = (x: number, y: number) => `${x} ${y} 110 .6 re f ${x} ${y} .6 20 re f`;
  const none = () => '';
  const figures = [['Region', 'Q1 2026', 'Q2 2026'], ['North', '1,200', '1,500'], ['South', '800', '760'], ['Island', '95', '133']];
  for (const border of [boxes, bars, none]) {
    const result = await read(page(figures, border));
    assert.match(result, /\| Region \| Q1 2026 \| Q2 2026 \|\n\| --- \| --- \| --- \|\n\| North \| 1,200 \| 1,500 \|\n\| South \| 800 \| 760 \|\n\| Island \| 95 \| 133 \|/);
  }
  // Aligned words without borders or figures may be columns of prose, so they stay as text.
  const words = [['Monday', 'Start here', 'Check in'], ['Tuesday', 'Read this', 'Sign off'], ['Friday', 'Clean up', 'Go home']];
  assert.doesNotMatch(await read(page(words, none)), /\|/);
  // A border that misses a column is not a table border.
  assert.doesNotMatch(await read(page(words, (x, y) => x > 200 ? '' : boxes(x, y))), /\|/);
});
