import assert from 'node:assert/strict';
import test from 'node:test';
import { findTrigger, matchCommands, matchFiles, promptCommands, replaceTrigger, typedTag } from '../client/src/composer-commands';

const at = (text: string) => findTrigger(text, text.length);
const files = [{ title: 'Oracle-VPS-Manual.pdf' }, { title: 'RayNote-Release-Guide.md' }, { title: 'Guide.md' }];

test('triggers start a word and leave ordinary text alone', () => {
  assert.deepEqual(at('@'), { kind: 'file', start: 0, query: '' });
  assert.deepEqual(at('what is in @Ray'), { kind: 'file', start: 11, query: 'ray' });
  assert.deepEqual(at('first line\n/St'), { kind: 'command', start: 11, query: 'st' });
  for (const text of ['me@example.com', 'and/or', '24/7', 'https://x', '/etc/hosts', '@ 5 pm', '/steps ']) assert.equal(at(text), undefined, text);
  assert.deepEqual(findTrigger('see @ray today', 8), { kind: 'file', start: 4, query: 'ray' });
});

test('choosing an entry removes only the typed trigger', () => {
  assert.deepEqual(replaceTrigger('see @ray today', 4, 8, ''), { text: 'see today', caret: 4 });
  assert.deepEqual(replaceTrigger('/co', 0, 3, 'Compare '), { text: 'Compare ', caret: 8 });
});

test('files match by the start of a name, then by a later word', () => {
  assert.deepEqual(matchFiles(files, 'guide').map(file => file.title), ['Guide.md', 'RayNote-Release-Guide.md']);
  assert.deepEqual(matchFiles(files, 'release guide').map(file => file.title), ['RayNote-Release-Guide.md']);
  assert.equal(matchFiles(files, '').length, 3);
  assert.equal(matchFiles(files, 'sam said').length, 0);
});

test('a full name typed by hand tags the file', () => {
  assert.deepEqual(typedTag('What does @raynote-release-guide.md say?', files),
    { file: files[1], text: 'What does raynote-release-guide.md say?' });
  assert.equal(typedTag('mail x@Guide.md', files), undefined);
  assert.equal(typedTag('@Guide.mdx', files), undefined);
});

test('commands match by name before title', () => {
  assert.equal(matchCommands(promptCommands, 'st')[0].name, 'steps');
  assert.deepEqual(matchCommands(promptCommands, 'simply').map(item => item.name), ['explain']);
  assert.equal(matchCommands(promptCommands, 'download').length, 0);
});
