import { Router } from 'express';
import { z } from 'zod';
import { incidentStatuses, priorities } from '../shared/contracts.js';
import { allow } from './auth.js';
import { HttpError, objectId, parse, requiredText } from './config.js';
import { Incident } from './models.js';

const input = z.object({
  title: requiredText(160),
  description: requiredText(5000),
  priority: z.enum(priorities).default('P3'),
  status: z.enum(incidentStatuses).default('Open'),
  resolution: z.string().trim().max(5000).default(''),
});
const incidentFields = 'title description priority status resolution createdAt';

function ensureResolution(status: string, resolution: string) {
  if (status === 'Resolved' && !resolution) throw new HttpError(400, 'Record a resolution before resolving an incident.');
}

export const incidentRoutes = Router();
incidentRoutes.get('/', async (_req, res) => {
  res.json(await Incident.find().select(incidentFields).sort({ createdAt: -1 }).limit(100).lean());
});
incidentRoutes.post('/', allow('admin', 'operator'), async (req, res) => {
  const data = parse(input, req.body);
  ensureResolution(data.status, data.resolution);
  res.status(201).json(await Incident.create(data));
});
incidentRoutes.patch('/:id', allow('admin', 'operator'), async (req, res) => {
  const id = parse(objectId, req.params.id);
  const changes = parse(z.object({
    status: z.enum(incidentStatuses).optional(),
    resolution: z.string().trim().max(5000).optional(),
  }).refine(value => value.status !== undefined || value.resolution !== undefined, 'Provide a status or resolution.'), req.body);
  const current = await Incident.findById(id).select('status resolution updatedAt').lean();
  if (!current) throw new HttpError(404, 'Incident not found.');
  ensureResolution(changes.status ?? current.status, changes.resolution ?? current.resolution ?? '');
  // Validate and update the same incident version. A concurrent edit could invalidate the
  // resolution check, and the old vector describes the previous incident text.
  const result = await Incident.findOneAndUpdate({ _id: id, updatedAt: current.updatedAt }, {
    $set: changes, $unset: { embedding: '', embeddingModel: '' },
  }, { returnDocument: 'after' }).select(incidentFields).lean();
  if (!result) throw new HttpError(409, 'The incident changed. Refresh it and try again.');
  res.json(result);
});
