// Local stand-in for Upstash Redis (admin server, tests): the same small command set as api/_lib/vercel.js
// redisStore, kept in memory, plus sample counts so the counter can be seen without Vercel.
//   seed(store, level, { root, days }): level 'none' (empty), 'low' (under the default threshold: a few dozen games
//   a day) or 'high' (thousands of games), for today and the days before that have a puzzle.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { eventFields, ORDER, EARLIEST } from '../../api/_lib/core.js';

export function memoryStore() {
  const data = new Map();
  const hash = k => { if (!data.has(k)) data.set(k, new Map()); return data.get(k); };
  return {
    data,
    clear: () => data.clear(),
    async sadd(k, m) { if (!data.has(k)) data.set(k, new Set()); const s = data.get(k); if (s.has(m)) return 0; s.add(m); return 1; },
    async hincrby(k, f, n) { const h = hash(k); const v = (Number(h.get(f)) || 0) + n; h.set(f, String(v)); return v; },
    async hgetall(k) { const h = data.get(k); return h instanceof Map ? Object.fromEntries(h) : {}; },
    async hset(k, obj) { const h = hash(k); for (const [f, v] of Object.entries(obj)) h.set(f, String(v)); return Object.keys(obj).length; },
    async incr(k) { const v = (Number(data.get(k)) || 0) + 1; data.set(k, v); return v; },
    async expire() { return 1; },
    async bump(k, fields) { const h = hash(k); for (const f of fields) h.set(f, String((Number(h.get(f)) || 0) + 1)); },
    async hgetallMany(keys) { return keys.map(k => { const h = data.get(k); return h instanceof Map ? Object.fromEntries(h) : {}; }); }
  };
}

const day = (n = 0) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const readJson = async f => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return null; } };

/** Small deterministic random generator, so a level always gives the same picture. */
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

export async function seed(store, level, { root, days = 8 } = {}) {
  store.clear();
  if (level === 'none') return { level, days: 0 };
  const rand = rng(level === 'high' ? 7 : 3);
  for (let k = 0; k < days; k++) {
    const date = day(-k);
    const games = level === 'high' ? 1400 + Math.floor(rand() * 1200) : 25 + Math.floor(rand() * 30);
    // Grid: about one in eight fills the whole grid.
    if (await readJson(path.join(root, 'grid', `${date}.json`))) {
      for (let g = 0; g < games; g++) {
        await store.hincrby(`sum:grid:${date}`, 'played', 1);
        if (rand() < 0.12) await store.hincrby(`sum:grid:${date}`, 'won', 1);
      }
    }
    // Career Path: about two in three find the player.
    if (await readJson(path.join(root, 'path', `${date}.json`))) {
      const n = Math.round(games * 0.6);
      for (let g = 0; g < n; g++) {
        await store.hincrby(`sum:path:${date}`, 'played', 1);
        if (rand() < 0.66) await store.hincrby(`sum:path:${date}`, 'won', 1);
      }
    }
    // Guess the Pro: about three in four find the player.
    if (await readJson(path.join(root, 'guess', `${date}.json`))) {
      const n = Math.round(games * 0.8);
      for (let g = 0; g < n; g++) {
        const won = rand() < 0.76;
        await store.hincrby(`sum:guess:${date}`, 'played', 1);
        if (won) await store.hincrby(`sum:guess:${date}`, 'won', 1);
      }
    }
    await seedEvents(store, date, games, rand, root);
  }
  return { level, days };
}

/* Sample game events for the admin's statistics (api/_lib/core.js eventFields + bump): per game a funnel
   view → start → finish → share, a bit of archive play and of moving on to the next game. Grid is the hardest. */
const PROFILE = {   // start, finish (of the started), win (of the finished), max tries
  guess: { start: 0.8, finish: 0.9, win: 0.78, tries: 12 },
  path: { start: 0.75, finish: 0.95, win: 0.62, tries: 5 },
  grid: { start: 0.62, finish: 0.8, win: 0.15, tries: 9 }
};
async function seedEvents(store, date, games, rand, root) {
  const now = new Date(`${date}T12:00:00Z`);
  const pick = list => list[Math.floor(rand() * list.length)];
  const send = async body => {
    const r = eventFields(body, now);
    if (r.error) return;
    await store.bump(`ev:${date}`, r.day);
    if (r.board) await store.bump(r.board.key, r.board.fields);
  };
  for (const mode of ORDER) {
    if (!(await readJson(path.join(root, mode, `${date}.json`)))) continue;
    const p = PROFILE[mode];
    // A board's own difficulty: some days are clearly harder or easier.
    const shift = (rand() - 0.5) * 0.4;
    const n = Math.round(games * (mode === 'guess' ? 1 : mode === 'path' ? 0.7 : 0.6));
    for (let g = 0; g < n; g++) {
      const lang = pick(['en', 'en', 'en', 'pl', 'pl', 'es', 'fr']);
      const returning = rand() < 0.55;
      await send({ e: 'view', mode, lang, visitor: returning ? 'returning' : 'new', days: returning ? pick(['1', '2-3', '4-7', '8-14', '15-30']) : '0' });
      if (rand() < 0.12) await send({ e: 'guide', mode, lang, auto: !returning, done: rand() < 0.6 });
      if (rand() > p.start) continue;
      await send({ e: 'start', mode, lang, date });
      if (rand() > p.finish) continue;
      const won = rand() < Math.min(0.97, Math.max(0.03, p.win + shift));
      const result = won ? 'won' : mode === 'guess' ? 'gave-up' : pick(['lost', 'lost', 'gave-up']);
      const tries = mode === 'grid' ? 9 : 1 + Math.floor(rand() * p.tries);
      const score = mode === 'grid' ? (won ? 9 : Math.floor(rand() * 9)) : undefined;
      const secs = Math.round(20 + rand() * rand() * (mode === 'grid' ? 900 : 400));
      const first = rand() < 0.6;
      await send({ e: 'finish', mode, lang, date, result, tries, score, secs, first, streak: first ? 1 + Math.floor(rand() * 20) : undefined, all: rand() < 0.1 });
      if (rand() < 0.1) await send({ e: 'share', mode, lang, date, method: rand() < 0.4 ? 'native' : 'copy', result });
      if (rand() < 0.3) await send({ e: 'next', mode, lang, to: pick(ORDER.filter(m => m !== mode)) });
    }
    // Archive: a few games of older puzzles.
    for (let g = 0; g < Math.ceil(n * 0.05); g++) {
      const back = new Date(now); back.setUTCDate(back.getUTCDate() - 2 - Math.floor(rand() * 20));
      const old = back.toISOString().slice(0, 10);
      if (old < EARLIEST[mode]) continue;
      await send({ e: 'start', mode, lang: 'en', date: old });
    }
  }
  if (rand() < 0.5) await send({ e: 'lang', mode: 'guess', lang: 'en', to: 'pl' });
}
