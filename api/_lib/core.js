// "N players played today" for both games — the logic shared by the Vercel Functions (api/*.js, Upstash Redis) and the local
// admin server (scripts/admin-server.js, an in-memory store with sample data). No accounts, no personal data:
// a result carries a random device id made in the browser (one result per device, game and day), and requests
// are rate-limited by a salted, daily hash of the IP address — the address itself is never stored.
//
// ctx = { store, loadBoard(mode, date) → board JSON | null, ipHash: string, now?: Date }
// store: sadd(key, member) → 1 | 0, hincrby(key, field, n), hgetall(key) → {}, hset(key, obj), incr(key) → n,
//        expire(key, seconds), pipeline-free; every call is one Redis command.
//
// Keys (all per-day keys expire after RETENTION_DAYS):
//   dev:{mode}:{date}          set of device ids that already sent that day's result
//   sum:{mode}:{date}          hash: played, won
//   rl:{ipHash}:{minute}       rate-limit counter (2 min)
//   config                     hash: showThreshold
//   ev:{day}, bd:{mode}:{date} game event counters (see "Game events" below)

export const RETENTION_DAYS = 90;
export const DEFAULT_CONFIG = { showThreshold: 100 };
const RATE_LIMIT = { post: 20, get: 120, event: 60 };      // per IP hash and minute
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DEVICE = /^[a-z0-9-]{16,64}$/i;
const MODES = ['grid', 'guess', 'path'];
const MAX_GUESSES = { guess: 500, path: 5 };

const day = (now, n = 0) => { const d = new Date(now); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const reply = (status, body, headers = {}) => ({ status, body, headers });
const bad = msg => reply(400, { error: msg });
const keep = RETENTION_DAYS * 86400;

/** Rate limit: false when this IP hash made too many requests of this kind in the current minute. */
async function allowed(ctx, kind) {
  if (!ctx.ipHash) return true;
  const minute = Math.floor((ctx.now || new Date()).getTime() / 60000);
  const key = `rl:${kind}:${ctx.ipHash}:${minute}`;
  const n = await ctx.store.incr(key);
  if (n === 1) await ctx.store.expire(key, 120);
  return n <= RATE_LIMIT[kind];
}

export async function getConfig(store) {
  const raw = await store.hgetall('config');
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.round(Number(v)) : d);
  return { showThreshold: num(raw?.showThreshold, DEFAULT_CONFIG.showThreshold) };
}

/** POST /api/result — body { mode, date, device, cells? (Grid: 9 × playerId | null), won?, guesses? (Guess) }. */
export async function postResult(body, ctx) {
  if (!(await allowed(ctx, 'post'))) return reply(429, { error: 'Too many requests' });
  const now = ctx.now || new Date();
  const { mode, date, device } = body || {};
  if (!MODES.includes(mode)) return bad('mode');
  if (!DATE.test(date || '') || (date !== day(now) && date !== day(now, -1))) return bad('date');   // today's puzzle (or yesterday's, finished after midnight)
  if (!DEVICE.test(device || '')) return bad('device');
  const board = await ctx.loadBoard(mode, date);
  if (!board) return bad('no puzzle');

  let won;
  if (mode === 'grid') {
    if (!Array.isArray(body.cells) || body.cells.length !== 9) return bad('cells');
    const seen = new Set();
    for (let i = 0; i < 9; i++) {
      const id = body.cells[i];
      if (id === null) continue;
      // Only players that fit the cell, each once — anything else did not come from this board.
      if (typeof id !== 'string' || seen.has(id) || !board.answers?.[Math.floor(i / 3)]?.[i % 3]?.includes(id)) return bad('cells');
      seen.add(id);
    }
    won = seen.size === 9;
  } else {
    const g = body.guesses;
    if (!Number.isInteger(g) || g < 1 || g > MAX_GUESSES[mode] || typeof body.won !== 'boolean') return bad('guesses');
    won = body.won;
  }

  // One result per device, game and day.
  const devKey = `dev:${mode}:${date}`;
  if (!(await ctx.store.sadd(devKey, device))) return reply(409, { error: 'already sent' });
  await ctx.store.expire(devKey, 3 * 86400);
  const sumKey = `sum:${mode}:${date}`;
  await ctx.store.hincrby(sumKey, 'played', 1);
  if (won) await ctx.store.hincrby(sumKey, 'won', 1);
  await ctx.store.expire(sumKey, keep);
  return reply(200, { ok: true });
}

async function summary(store, mode, date) {
  const s = await store.hgetall(`sum:${mode}:${date}`);
  const played = Number(s?.played) || 0, won = Number(s?.won) || 0;
  return { played, won, winPct: played ? Math.round(won / played * 100) : 0 };
}

/** GET /api/stats?mode&date — finished games and wins. */
export async function getStats(query, ctx) {
  if (!(await allowed(ctx, 'get'))) return reply(429, { error: 'Too many requests' });
  const { mode, date } = query || {};
  if (!MODES.includes(mode)) return bad('mode');
  if (!DATE.test(date || '')) return bad('date');
  return reply(200, await summary(ctx.store, mode, date), { 'Cache-Control': 'public, max-age=60, s-maxage=60' });
}

/** GET /api/config — the display thresholds the game uses. */
export async function getPublicConfig(ctx) {
  return reply(200, await getConfig(ctx.store), { 'Cache-Control': 'public, max-age=300, s-maxage=300' });
}

/* ---------- Admin (Bearer ADMIN_TOKEN) ---------- */

export const authorized = (header, token) => Boolean(token) && header === `Bearer ${token}`;

/** GET /api/admin/stats?days=14 — finished games per day and game. */
export async function adminStats(query, ctx) {
  const now = ctx.now || new Date();
  const days = Math.min(Math.max(Number(query?.days) || 14, 1), 60);
  const list = [];
  for (let k = 0; k < days; k++) {
    const d = day(now, -k);
    list.push({ date: d, grid: await summary(ctx.store, 'grid', d), guess: await summary(ctx.store, 'guess', d), path: await summary(ctx.store, 'path', d) });
  }
  return reply(200, { days: list, config: await getConfig(ctx.store) });
}

/** PUT /api/admin/config — { showThreshold } (a whole number ≥ 0). */
export async function adminSetConfig(body, ctx) {
  const out = {};
  for (const k of ['showThreshold']) {
    const v = Number(body?.[k]);
    if (!Number.isInteger(v) || v < 0 || v > 1e6) return bad(k);
    out[k] = v;
  }
  await ctx.store.hset('config', out);
  return reply(200, out);
}

/* ---------- Game events (POST /api/event, GET /api/admin/events) ----------
   Only aggregated counters, nothing per person. Every event becomes a list of hash fields that are each +1:
     ev:{UTC day}            what happened that day (views, starts, finishes, times, shares, next mode, guide, languages…)
     bd:{mode}:{puzzle date} one puzzle: start, finish, won/lost/gave-up, tries (sum), score.N (Grid), time.*, share
   Both kept EVENT_RETENTION_DAYS. One store.bump per key (Redis: one EVAL). The fields of each event are listed in
   docs/superpowers/plans/2026-12-01-game-events.md (Task 1). */

export const ORDER = ['guess', 'path', 'grid'];
export const EVENT_RETENTION_DAYS = 400;
export const EARLIEST = { guess: '2026-11-12', path: '2026-11-22', grid: '2026-10-17' };
const LANGS = ['pl', 'en', 'es', 'fr'];
const DAY_RANGES = ['0', '1', '2-3', '4-7', '8-14', '15-30', '31-60', '61-90', '90+'];
const RESULTS = ['won', 'lost', 'gave-up'];
const MAX_TRIES = { guess: 500, path: 5, grid: 9 };
const STREAK = [[1, '1'], [3, '2-3'], [7, '4-7'], [14, '8-14'], [30, '15-30'], [60, '31-60'], [90, '61-90']];
const TIME = [[60, '<1m'], [120, '1-2m'], [300, '2-5m'], [600, '5-10m'], [1200, '10-20m']];
const AGE = [[1, '1'], [7, '2-7'], [30, '8-30']];
const bucket = (list, n, last) => list.find(([max]) => n <= max)?.[1] || last;
const timeBucket = s => TIME.find(([max]) => s < max)?.[1] || '20m+';
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const EVENT_KEYS = {
  view: ['visitor', 'days'],
  start: ['date'],
  finish: ['date', 'result', 'tries', 'score', 'secs', 'first', 'streak', 'all'],
  share: ['date', 'method', 'result'],
  next: ['to'],
  guide: ['auto', 'done'],
  lang: ['to']
};

/** An event → { day: fields of ev:{day}, board: { key, fields } | null }, or { error } for anything unexpected. */
export function eventFields(body, now = new Date()) {
  const err = error => ({ error });
  if (!body || typeof body !== 'object' || Array.isArray(body)) return err('body');
  const { e, mode, lang } = body;
  if (!Object.hasOwn(EVENT_KEYS, e)) return err('e');
  if (!ORDER.includes(mode)) return err('mode');
  if (!LANGS.includes(lang)) return err('lang');
  for (const k of Object.keys(body)) if (!['e', 'mode', 'lang', ...EVENT_KEYS[e]].includes(k)) return err(k);
  const today = day(now);
  const M = mode;
  let date = null, when = null;
  if (EVENT_KEYS[e].includes('date')) {
    date = body.date;
    if (!DATE.test(date || '') || date < EARLIEST[mode] || date > day(now, 1)) return err('date');
    when = date >= day(now, -1) ? 'today' : 'archive';   // yesterday's puzzle finished after midnight = today's game
  }
  const dayF = [], boardF = [];
  switch (e) {
    case 'view':
      if (!['new', 'returning'].includes(body.visitor)) return err('visitor');
      if (!DAY_RANGES.includes(body.days)) return err('days');
      dayF.push(`${M}.view.${body.visitor}`, `${M}.days.${body.days}`, `${M}.lang.${lang}`);
      break;
    case 'start':
      dayF.push(`${M}.start.${when}`);
      if (when === 'archive') dayF.push(`${M}.archive.age.${bucket(AGE, daysBetween(date, today), '31+')}`, `${M}.archive.board.${date}`);
      boardF.push('start');
      break;
    case 'finish': {
      const { result, tries, score, secs, first, streak, all } = body;
      if (!RESULTS.includes(result)) return err('result');
      if (!isInt(tries, 0, MAX_TRIES[mode])) return err('tries');
      if (mode === 'grid' ? !isInt(score, 0, 9) : score !== undefined) return err('score');
      if (secs !== undefined && !isInt(secs, 0, 30 * 86400)) return err('secs');
      if (first !== undefined && typeof first !== 'boolean') return err('first');
      if (all !== undefined && typeof all !== 'boolean') return err('all');
      if (streak !== undefined && !isInt(streak, 1, 100000)) return err('streak');
      dayF.push(`${M}.finish.${when}.${result}`);
      boardF.push('finish', result, ...Array(Math.min(tries, 50)).fill('tries'));
      if (mode === 'grid') boardF.push(`score.${score}`);
      if (secs !== undefined) {
        const t = timeBucket(secs);
        boardF.push(`time.${t}`);
        if (when === 'today') dayF.push(`${M}.time.${t}`);
      }
      if (first && streak) dayF.push(`streak.${bucket(STREAK, streak, '90+')}`);
      if (all) dayF.push('alldone');
      break;
    }
    case 'share':
      if (!['native', 'x', 'copy'].includes(body.method)) return err('method');
      if (!RESULTS.includes(body.result)) return err('result');
      dayF.push(`${M}.share.${body.method}`);
      boardF.push('share');
      break;
    case 'next':
      if (!ORDER.includes(body.to) || body.to === mode) return err('to');
      dayF.push(`next.${M}.${body.to}`);
      break;
    case 'guide':
      if (typeof body.auto !== 'boolean' || typeof body.done !== 'boolean') return err('guide');
      dayF.push(`guide.${M}.${body.auto ? 'auto' : 'button'}.${body.done ? 'done' : 'skip'}`);
      break;
    case 'lang':
      if (!LANGS.includes(body.to) || body.to === lang) return err('to');
      dayF.push(`langswitch.${body.to}`);
      break;
  }
  return { day: dayF, board: boardF.length ? { key: `bd:${M}:${date}`, fields: boardF } : null };
}

/** POST /api/event — one game event (JSON, also as a text/plain string from sendBeacon). */
export async function postEvent(body, ctx) {
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  const now = ctx.now || new Date();
  const r = eventFields(body, now);
  if (r.error) return bad(r.error);
  if (!(await allowed(ctx, 'event'))) return reply(429, { error: 'Too many requests' });
  const ttl = EVENT_RETENTION_DAYS * 86400;
  await ctx.store.bump(`ev:${day(now)}`, r.day, ttl);
  if (r.board) await ctx.store.bump(r.board.key, r.board.fields, ttl);
  return reply(204, null);
}

const numbers = h => Object.fromEntries(Object.entries(h || {}).map(([k, v]) => [k, Number(v) || 0]));

/** GET /api/admin/events?from&to — the period's days (default: the last 7) and the puzzles played in it. */
export async function adminEvents(query, ctx) {
  const now = ctx.now || new Date();
  const to = query?.to || day(now);
  const from = query?.from || (DATE.test(to) ? day(new Date(Date.parse(to)), -6) : '');
  if (!DATE.test(from) || !DATE.test(to) || from > to || daysBetween(from, to) >= EVENT_RETENTION_DAYS) return bad('period');
  const dates = [];
  for (let d = to; d >= from; d = day(new Date(Date.parse(d)), -1)) dates.push(d);
  const days = (await ctx.store.hgetallMany(dates.map(d => `ev:${d}`))).map((h, i) => ({ date: dates[i], ev: numbers(h) }));
  // Puzzles: those of the period's days, plus archive puzzles started in it.
  const wanted = Object.fromEntries(ORDER.map(m => [m, new Set(dates.filter(d => d >= EARLIEST[m]))]));
  for (const { ev } of days) for (const k of Object.keys(ev)) {
    const [, m, d] = /^(\w+)\.archive\.board\.(\d{4}-\d{2}-\d{2})$/.exec(k) || [];
    if (m && wanted[m]) wanted[m].add(d);
  }
  const keys = ORDER.flatMap(m => [...wanted[m]].sort().reverse().map(d => [m, d]));
  const vals = await ctx.store.hgetallMany(keys.map(([m, d]) => `bd:${m}:${d}`));
  const boards = Object.fromEntries(ORDER.map(m => [m, []]));
  keys.forEach(([m, d], i) => boards[m].push({ date: d, ...numbers(vals[i]) }));
  return reply(200, { from, to, days, boards });
}
