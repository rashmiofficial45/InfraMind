import { Router } from 'express';
import { z } from 'zod';
import { account, authenticate, throttle } from './auth.js';
import { HttpError, objectId, parse } from './config.js';
import { Conversation, Space, SpaceFile } from './models.js';
import type { Ollama } from './ollama.js';

// A public lookup can finish while a private generation owns the model queue.
// Only its short final write must exclude deletion of the same space. As with
// the inference queue, this lock assumes one app process.
const spaceWrites = new Map<string, Promise<void>>();
export async function withSpaceWrite<T>(id: string, run: () => Promise<T>, signal?: AbortSignal) {
  const key = id.toLowerCase();
  const previous = spaceWrites.get(key);
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  spaceWrites.set(key, promise);
  try {
    await previous;
    signal?.throwIfAborted();
    return await run();
  } finally {
    release();
    // A later writer may already be waiting on this promise. Removing its entry would let the next
    // request skip the queue.
    if (spaceWrites.get(key) === promise) spaceWrites.delete(key);
  }
}

/** Use the same 404 for missing and inaccessible spaces to avoid confirming another owner’s IDs. */
export async function requireSpace(ownerId: string, value: unknown) {
  const id = parse(objectId, value);
  if (!await Space.exists({ _id: id, ownerId })) throw new HttpError(404, 'Space not found.');
  return id;
}

const input = z.strictObject({ name: z.string().trim().min(1).max(64) });
function spaceName(body: unknown) {
  const { name } = parse(input, body);
  // Preserve spelling for display while treating case and Unicode compatibility variants as the
  // same name within an account.
  return { name, nameKey: name.normalize('NFKC').toLowerCase() };
}

export function spaceRoutes(ai: Ollama, onSpaceDeleted?: (spaceId: string) => void) {
  const router = Router();
  const writes = throttle(20, 'Too many space changes. Try again in a minute.', 60_000, 'space_writes', 10);
  router.get('/', async (req, res) => {
    const spaces = await Space.find({ ownerId: account(req)._id }).sort({ createdAt: -1 }).select('name').lean();
    // Count searchable files here. Paused jobs consume storage but have no published passages.
    const totals = await SpaceFile.aggregate([
      { $match: { spaceId: { $in: spaces.map(space => space._id) }, status: 'ready' } },
      { $group: { _id: '$spaceId', files: { $sum: 1 }, parts: { $sum: '$parts' } } },
    ]);
    const bySpace = new Map(totals.map(item => [String(item._id), item]));
    res.json(spaces.map(space => {
      const count = bySpace.get(String(space._id));
      return { ...space, files: count?.files ?? 0, parts: count?.parts ?? 0 };
    }));
  });

  router.post('/', writes, async (req, res) => {
    const ownerId = account(req)._id;
    const names = spaceName(req.body);
    if (await Space.countDocuments({ ownerId }) >= 20) throw new HttpError(409, 'You can have up to 20 spaces.');
    const space = await Space.create({ ...names, ownerId });
    res.status(201).json({ _id: space._id, name: space.name, files: 0, parts: 0 });
  });

  router.patch('/:id', writes, async (req, res) => {
    const _id = parse(objectId, req.params.id);
    const space = await Space.findOneAndUpdate({ _id, ownerId: account(req)._id },
      { $set: spaceName(req.body) }, { returnDocument: 'after' }).select('name');
    if (!space) throw new HttpError(404, 'Space not found.');
    res.json(space);
  });

  router.delete('/:id', writes, async (req, res) => {
    // Serialize with file writes and chat creation. Never cascade into files or history.
    await ai.exclusive(async () => {
      const ownerId = (await authenticate(req))._id;
      const spaceId = await requireSpace(ownerId, req.params.id);
      await withSpaceWrite(spaceId, async () => {
        // Check every file state, including paused uploads that are invisible in the ready-file
        // counts.
        if (await SpaceFile.exists({ spaceId }) || await Conversation.exists({ spaceId })) {
          throw new HttpError(409, 'Remove the files and saved chats in this space before deleting it.');
        }
        await Space.deleteOne({ _id: spaceId, ownerId });
        onSpaceDeleted?.(spaceId);
      });
    });
    res.sendStatus(204);
  });
  return router;
}
