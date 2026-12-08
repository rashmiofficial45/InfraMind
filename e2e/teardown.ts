import mongoose from 'mongoose';

export default async function teardown() {
  const uri = process.env.INFRAMIND_BROWSER_TEST_URI;
  if (!uri || !/^\/inframind_browser_[a-f0-9]{32}$/.test(new URL(uri).pathname)) return;
  await mongoose.connect(uri);
  try { await mongoose.connection.dropDatabase(); }
  finally { await mongoose.disconnect(); }
}
