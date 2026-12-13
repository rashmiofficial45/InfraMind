import test from 'node:test';
import assert from 'node:assert/strict';
import { homeSpace, sectionIndex, spaceRoute } from '../client/src/workspace-routes.js';

test('opening a dashboard starts in uploads while explicit routes and landing questions win', () => {
  assert.equal(spaceRoute('')?.home, true);
  assert.equal(spaceRoute('', true), null);
  assert.equal(spaceRoute('#files', true)?.home, true);
  assert.equal(spaceRoute('#spaces')?.home, false);
  const id = 'af'.repeat(12);
  assert.deepEqual(spaceRoute('#spaces/' + id + '/chat'), { id, chat: true, home: false });
  assert.equal(spaceRoute('#spaces/' + id, true)?.id, id);
  for (const hash of ['#copilot', '#chat', '#knowledge', '#spaces/invalid', '#overview']) {
    assert.equal(spaceRoute(hash), null);
  }
});

test('opening the upload screen reuses My files or the oldest space after a rename', () => {
  const make = (name: string) => ({ name, _id: name, files: 0, parts: 0 });
  assert.equal(homeSpace([]), undefined);
  assert.equal(homeSpace([make('Other'), make('MY FILES'), make('First')])?.name, 'MY FILES');
  assert.equal(homeSpace([make('Other'), make('First')])?.name, 'First');
});

test('the same four destinations stay selected across aliases, drafts and named spaces', () => {
  const id = 'ab'.repeat(12);
  assert.deepEqual(['#files', '#chat', '#spaces', '#ask-files'].map(hash => sectionIndex(hash)), [0, 1, 2, 3]);
  assert.equal(sectionIndex(''), 0);
  assert.equal(sectionIndex('', true), 1);
  assert.equal(sectionIndex('#copilot'), 1);
  assert.equal(sectionIndex('#spaces/' + id), 0);
  assert.equal(sectionIndex('#spaces/' + id + '/chat'), 3);
  assert.equal(sectionIndex('#knowledge'), -1);
  assert.equal(spaceRoute('#ask-files')?.home, true);
});

test('space conversation links parse both IDs and reject invalid paths', () => {
  const id = 'ab'.repeat(12);
  const thread = 'cd'.repeat(12);
  assert.deepEqual(spaceRoute('#spaces/' + id + '/chat/' + thread), { id, chat: true, home: false, thread });
  assert.equal(spaceRoute('#spaces/' + id + '/chat/bad'), null);
});
