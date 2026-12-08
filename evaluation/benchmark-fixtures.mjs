export function benchmarkPdf(pages) {
  const objects = [null, '', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const pageIds = [];
  for (let page = 1; page <= pages; page++) {
    const instructions = ['BT /F1 16 Tf 50 750 Td (Synthetic facilities handbook, page ' + page + ') Tj ET'];
    for (let line = 0; line < 13; line++) {
      instructions.push('BT /F1 10 Tf 50 ' + (726 - line * 23) + ' Td (Facility ' + page +
        ' inspection point ' + (line + 1) + ' uses a scheduled review and a written log.) Tj ET');
    }
    instructions.push('BT /F1 10 Tf 50 392 Td (The facility ' + page + ' audit interval is ' + (20 + page) + ' days.) Tj ET');
    const stream = instructions.join('\n');
    const content = objects.push('<< /Length ' + Buffer.byteLength(stream) + ' >>\nstream\n' + stream + '\nendstream') - 1;
    pageIds.push(objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + content + ' 0 R >>') - 1);
  }
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = '<< /Type /Pages /Kids [' + pageIds.map(id => id + ' 0 R').join(' ') + '] /Count ' + pages + ' >>';
  let body = '%PDF-1.4\n';
  const offsets = ['0000000000 65535 f \n'];
  for (let id = 1; id < objects.length; id++) {
    offsets.push(String(Buffer.byteLength(body)).padStart(10, '0') + ' 00000 n \n');
    body += id + ' 0 obj\n' + objects[id] + '\nendobj\n';
  }
  const xref = Buffer.byteLength(body);
  return Buffer.from(body + 'xref\n0 ' + objects.length + '\n' + offsets.join('') + 'trailer\n<< /Size ' + objects.length +
    ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
}
