import test from 'node:test';
import assert from 'node:assert/strict';
import { chatHash, homeSpace, workspaceThread, spaceRoute } from '../client/src/workspace-routes.js';

test('opening a dashboard starts in private chat while explicit routes and landing questions win', () => {
  assert.equal(spaceRoute('')?.home, true);
  assert.equal(spaceRoute('')?.chat, true);
  assert.equal(spaceRoute('#files')?.chat, false);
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

test('history links preserve the workspace and reject malformed thread IDs', () => {
  const thread = 'cd'.repeat(12);
  assert.equal(chatHash(true), '#copilot');
  assert.equal(chatHash(false), '#chat');
  for (const team of [true, false]) {
    assert.equal(workspaceThread(chatHash(team, undefined, thread)), thread);
    assert.equal(spaceRoute(chatHash(team, 'ab'.repeat(12), thread))?.thread, thread);
  }
  assert.equal(workspaceThread('#chat/invalid'), undefined);
  assert.equal(spaceRoute('#ask-files')?.home, true);
});

test('space conversation links parse both IDs and reject invalid paths', () => {
  const id = 'ab'.repeat(12);
  const thread = 'cd'.repeat(12);
  assert.deepEqual(spaceRoute('#spaces/' + id + '/chat/' + thread), { id, chat: true, home: false, thread });
  assert.equal(spaceRoute('#spaces/' + id + '/chat/bad'), null);
});
