import { Router } from 'express';
import { Operation } from './models.js';

export async function recordOperation(
  kind: string, outcome: string, start: number,
  detail: { retrievalMs?: number; tokens?: number; tokensPerSecond?: number } = {},
) {
  try {
    await Operation.create({ kind, outcome, latencyMs: Math.round(performance.now() - start), ...detail });
  } catch {
    console.error('Could not record AI operation metrics.');
  }
}

export const observabilityRoutes = Router();
observabilityRoutes.get('/', async (_req, res) => {
  const rows = await Operation.find().sort({ createdAt: -1 }).limit(200)
    .select('kind outcome latencyMs retrievalMs tokens tokensPerSecond createdAt').lean();
  const finished = rows.filter(row => row.outcome === 'answered' || row.outcome === 'insufficient');
  const latencies = finished.map(row => row.latencyMs).sort((a, b) => a - b);
  const percentile = (p: number) => latencies.length ? latencies[Math.ceil(latencies.length * p) - 1] : null;
  res.json({ rows, completed: finished.length, p50: percentile(.5), p95: percentile(.95) });
});
