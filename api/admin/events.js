// GET /api/admin/events?from=YYYY-MM-DD&to=YYYY-MM-DD — Authorization: Bearer ADMIN_TOKEN (api/_lib/core.js adminEvents).
import { adminEvents, authorized } from '../_lib/core.js';
import { ctxFor, respond } from '../_lib/vercel.js';

export default async function handler(req, res) {
  if (!authorized(req.headers.authorization, process.env.ADMIN_TOKEN)) return res.status(401).json({ error: 'unauthorized' });
  return respond(res, () => adminEvents(req.query, { ...ctxFor(req), ipHash: '' }));
}
