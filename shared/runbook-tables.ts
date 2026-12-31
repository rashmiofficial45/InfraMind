const divider = /\|(?:[ \t]*:?-{3,}:?[ \t]*\|){2,}/g;

export function findFlattenedTables(text: string) {
  const tables = [];
  let separator;
  divider.lastIndex = 0;
  while ((separator = divider.exec(text)) !== null) {
    // Use the divider to fix the expected row width. The first and last pipes enclose the row, so
    // the empty strings outside them do not count as cells.
    const columns = separator[0].split('|').length - 2;
    const lineStart = text.lastIndexOf('\n', separator.index - 1) + 1;
    const preceding = text.slice(lineStart, separator.index);
    // Start the header search at the divider. Earlier partial rows on this line cannot consume it.
    const header = new RegExp(`(\\|(?:[^|\\n]+\\|){${columns}})[ \\t]+$`).exec(preceding);
    if (!header || header[1].slice(1, -1).split('|').some(cell => !cell.trim())) continue;
    const row = new RegExp(`^[ \\t]+(\\|(?:[^|\\n]*\\|){${columns}})`);
    const lines = [header[1], separator[0]];
    let end = divider.lastIndex;
    let next;
    while ((next = row.exec(text.slice(end))) !== null) {
      if (next[1].slice(1, -1).split('|').some(cell => !cell.trim())) break;
      lines.push(next[1]);
      end += next[0].length;
    }
    if (lines.length === 2) continue;
    tables.push({ start: lineStart + header.index, end, lines });
    divider.lastIndex = end;
  }
  return tables;
}

export function formatRunbookTables(text: string) {
  // A question mark in a row used to split an excerpt into two separately cited fragments.
  const stitched = text.replace(/^(.*\|[ \t]*:?-{3,}:?[ \t]*\|[^\n]*) \[(\d+)\]\n\n(\|[^\n]+) \[\2\]$/gm, '$1 $3 [$2]');
  const tables = findFlattenedTables(stitched);
  let formatted = '';
  let cursor = 0;
  for (const [index, table] of tables.entries()) {
    const prefix = stitched.slice(cursor, table.start).trim();
    const heading = /[ \t]*(#{1,6}[ \t]+[^\n]+)$/.exec(prefix);
    if (heading) {
      const before = prefix.slice(0, heading.index).trimEnd();
      if (before) formatted += before + '\n\n';
      formatted += heading[1] + '\n\n';
    } else if (prefix) formatted += prefix + '\n\n';

    formatted += table.lines.join('\n') + '\n\n';
    cursor = table.end;
    const truncated = /^[ \t]+\|[^\n]+?(?=[ \t]+#{1,6}[ \t]+|\n|$)/.exec(stitched.slice(cursor));
    if (truncated && (!tables[index + 1] || cursor + truncated[0].length <= tables[index + 1].start)) {
      const citation = / +\[\d+\]$/.exec(truncated[0]);
      cursor += (citation?.index ?? truncated[0].length);
      formatted += 'The source excerpt ends mid-row.\n\n';
    }
  }
  return tables.length ? formatted + stitched.slice(cursor).trimStart() : text;
}

export function splitRunbookEvidence(text: string) {
  const excerpts = [];
  let cursor = 0;
  for (const table of findFlattenedTables(text)) {
    const before = text.slice(cursor, table.start).trimEnd();
    const heading = /[ \t]*(#{1,6}[ \t]+[^\n]+)$/.exec(before);
    const start = heading ? cursor + heading.index + heading[0].length - heading[1].length : table.start;
    excerpts.push(...text.slice(cursor, start).trim().split(/(?<=[.!?])\s+/), text.slice(start, table.end));
    cursor = table.end;
    // A chunk can terminate in a partial table row. It cannot serve as a complete excerpt.
    if (/^[ \t]+\|[^|\n]+$/.test(text.slice(cursor))) cursor = text.length;
  }
  excerpts.push(...text.slice(cursor).trim().split(/(?<=[.!?])\s+/));
  return excerpts.filter(Boolean);
}
