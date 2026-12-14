// Simulate startup recovery only in the disposable collection database.
import mongoose from 'mongoose';
import { reconcileDocuments } from '../dist-server/server/knowledge.js';
import { SpaceFile, SpaceChunk } from '../dist-server/server/models.js';
if (process.platform !== 'linux' || process.env.OLLAMA_URL !== 'http://inframind-ollama-1:11434')
  throw Error('Oracle staging only');
await mongoose.connect('mongodb://127.0.0.1:27930/im30_bulk');
try {
  const pending = await SpaceFile.find({ status: { $in: ['deleting', 'indexing'] } }).lean();
  if (pending.length !== 1 || pending[0].title !== 'long.pdf') throw Error('Unexpected staging state');
  const ready = await SpaceFile.countDocuments({ status: 'ready' });
  await reconcileDocuments();
  console.log({
    before: ready,
    after: await SpaceFile.countDocuments({ status: 'ready' }),
    retained: await SpaceFile.countDocuments({ title: 'long.pdf' }),
    leftovers: await SpaceChunk.countDocuments({ documentId: pending[0]._id }),
  });
} finally {
  await mongoose.disconnect();
}
