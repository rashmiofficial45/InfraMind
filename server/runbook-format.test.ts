import assert from 'node:assert/strict';
import test from 'node:test';
import { formatRunbookSelection, toggleRunbookTask } from '../client/src/runbook-format.js';

test('block formatting preserves unselected lines and the selected text', () => {
  const before = 'DNS operations\nOwned by infrastructure\nRecords';
  const withTitle = formatRunbookSelection(before, 0, 0, 'title');
  const subtitleAt = withTitle.value.indexOf('Owned');
  const withSubtitle = formatRunbookSelection(withTitle.value, subtitleAt, subtitleAt + 5, 'subtitle');
  const headingAt = withSubtitle.value.indexOf('Records');
  const withHeading = formatRunbookSelection(withSubtitle.value, headingAt, headingAt, 'heading');

  assert.equal(withTitle.start, 2);
  assert.equal(withSubtitle.value.slice(withSubtitle.start, withSubtitle.end), 'Owned');
  assert.equal(withHeading.value, '# DNS operations\n## Owned by infrastructure\n### Records');
});

test('formatting a blank first line inserts the marker before its newline', () => {
  assert.deepEqual(formatRunbookSelection('\nNotes', 0, 0, 'heading'), {
    value: '### \nNotes', start: 4, end: 4,
  });
});

test('list formatting replaces existing markers and leaves the next unselected line alone', () => {
  const before = '- Check logs\n- Verify upstream\nNotes';
  const formatted = formatRunbookSelection(before, 0, before.indexOf('Notes'), 'numbered');
  assert.equal(formatted.value, '1. Check logs\n2. Verify upstream\nNotes');
  assert.equal(formatted.end, formatted.value.indexOf('Notes'));

  const checklist = formatRunbookSelection(formatted.value, 0, formatted.end, 'checklist');
  assert.equal(checklist.value, '- [ ] Check logs\n- [ ] Verify upstream\nNotes');
  const selected = formatRunbookSelection('Logs\nHealth', 0, 11, 'bullet');
  assert.equal(selected.value, '- Logs\n- Health');
});

test('inline formatting selects the content and can be toggled with the same command', () => {
  const formatted = formatRunbookSelection('Check logs', 6, 10, 'bold');
  assert.deepEqual(formatted, { value: 'Check **logs**', start: 8, end: 12 });
  assert.deepEqual(formatRunbookSelection(formatted.value, formatted.start, formatted.end, 'bold'), {
    value: 'Check logs', start: 6, end: 10,
  });
  assert.equal(formatRunbookSelection('`name`', 0, 6, 'code').value, '`` `name` ``');
});

test('bold keeps selected whitespace outside its delimiters and preserves the range when toggled off', () => {
  const before = 'DNS validation and rollout';
  const formatted = formatRunbookSelection(before, 0, 'DNS validation '.length, 'bold');
  assert.equal(formatted.value, '**DNS validation** and rollout');
  assert.deepEqual(formatRunbookSelection(formatted.value, formatted.start, formatted.end, 'bold'), {
    value: before, start: 0, end: 'DNS validation '.length,
  });

  const padded = '  DNS validation  ';
  const italic = formatRunbookSelection(padded, 0, padded.length, 'italic');
  assert.equal(italic.value, '  *DNS validation*  ');
  assert.deepEqual(formatRunbookSelection(italic.value, italic.start, italic.end, 'italic'), {
    value: padded, start: 0, end: padded.length,
  });
  assert.deepEqual(formatRunbookSelection(padded, 0, 2, 'bold'), { value: padded, start: 0, end: 2 });
});

test('inline formatting handles multiple paragraphs and retains existing block syntax', () => {
  const before = '# DNS validation\n\nCheck the name  \n\n- [ ] Verify resolution\n> Escalate if needed';
  for (const [command, marker] of [['italic', '*'], ['bold', '**']] as const) {
    const formatted = formatRunbookSelection(before, 0, before.length, command);
    assert.equal(formatted.value, `# ${marker}DNS validation${marker}\n\n${marker}Check the name${marker}  \n\n- [ ] ${marker}Verify resolution${marker}\n> ${marker}Escalate if needed${marker}`);
    assert.deepEqual(formatRunbookSelection(formatted.value, formatted.start, formatted.end, command), {
      value: before, start: 0, end: before.length,
    });
  }
});

test('preview checkboxes update only the matching task while preserving surrounding Markdown', () => {
  const before = '# Release\r\n- [ ] Verify runbook\r\n  - [X] Check alerts\r\n- Plain text';
  const checked = toggleRunbookTask(before, 2, true);
  assert.equal(checked, '# Release\r\n- [x] Verify runbook\r\n  - [X] Check alerts\r\n- Plain text');
  assert.equal(toggleRunbookTask(checked, 3, false), '# Release\r\n- [x] Verify runbook\r\n  - [ ] Check alerts\r\n- Plain text');
  assert.equal(toggleRunbookTask(before, 4, true), before);
});

test('preview checkboxes also update task markers on indented continuation lines', () => {
  const before = '-\n  [ ] Verify records\n> 1.\n>    [x] Check DNS\n[ ] Plain bracketed text';
  const checked = toggleRunbookTask(before, 2, true);
  assert.equal(checked, '-\n  [x] Verify records\n> 1.\n>    [x] Check DNS\n[ ] Plain bracketed text');
  assert.equal(toggleRunbookTask(checked, 4, false), '-\n  [x] Verify records\n> 1.\n>    [ ] Check DNS\n[ ] Plain bracketed text');
  assert.equal(toggleRunbookTask(before, 5, true), before);
});
