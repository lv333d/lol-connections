// POST /api/event — one game event, counted as aggregated numbers (api/_lib/core.js postEvent).
import { postEvent } from './_lib/core.js';
import { ctxFor, respond } from './_lib/vercel.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  // sendBeacon sends text/plain: Vercel hands that over as a string, postEvent parses it.
  return respond(res, () => postEvent(req.body ?? null, ctxFor(req)));
}
