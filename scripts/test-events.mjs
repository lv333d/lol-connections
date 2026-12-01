// Checks of the game events (api/_lib/core.js eventFields / postEvent / adminEvents) on the in-memory store (npm test).
import assert from 'node:assert/strict';
import * as core from '../api/_lib/core.js';
import { memoryStore } from './lib/stats-mock.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const now = new Date('2026-12-01T12:00:00Z');
const store = memoryStore();
const ctx = () => ({ store, ipHash: '', now, loadBoard: async () => null });
const F = body => core.eventFields(body, now);
const has = (arr, ...items) => items.forEach(i => assert.ok(arr.includes(i), `missing ${i} in ${JSON.stringify(arr)}`));

assert.deepEqual(core.ORDER, ['guess', 'path', 'grid']);

// view
{
  const r = F({ e: 'view', mode: 'grid', lang: 'pl', visitor: 'new', days: '0' });
  assert.deepEqual(r.day.sort(), ['grid.days.0', 'grid.lang.pl', 'grid.view.new']);
  assert.equal(r.board, null);
}

// finish (Grid, today, full grid)
{
  const r = F({ e: 'finish', mode: 'grid', lang: 'en', date: '2026-12-01', result: 'won', tries: 9, score: 9, secs: 130, first: true, streak: 5, all: true });
  has(r.day, 'grid.finish.today.won', 'grid.time.2-5m', 'streak.4-7', 'alldone');
  assert.equal(r.board.key, 'bd:grid:2026-12-01');
  has(r.board.fields, 'finish', 'won', 'score.9', 'time.2-5m');
  assert.equal(r.board.fields.filter(f => f === 'tries').length, 9);
}

// finish yesterday's puzzle after midnight still counts as today's game
assert.ok(F({ e: 'finish', mode: 'path', lang: 'en', date: '2026-11-30', result: 'lost', tries: 5 }).day.includes('path.finish.today.lost'));

// start of an archive puzzle: its age
{
  const r = F({ e: 'start', mode: 'guess', lang: 'fr', date: '2026-11-20' });
  has(r.day, 'guess.start.archive', 'guess.archive.age.8-30');
  assert.deepEqual(r.board, { key: 'bd:guess:2026-11-20', fields: ['start'] });
}

// an old save without a start time: no time buckets, the rest counted
{
  const r = F({ e: 'finish', mode: 'guess', lang: 'pl', date: '2026-12-01', result: 'gave-up', tries: 3 });
  assert.ok(!r.day.some(f => f.includes('.time.')));
  assert.ok(!r.board.fields.some(f => f.startsWith('time.')));
  has(r.day, 'guess.finish.today.gave-up');
}

// Guess tries clipped to 50 in the board sum
assert.equal(F({ e: 'finish', mode: 'guess', lang: 'pl', date: '2026-12-01', result: 'won', tries: 300 }).board.fields.filter(f => f === 'tries').length, 50);

// share, next, guide, lang
has(F({ e: 'share', mode: 'path', lang: 'es', date: '2026-12-01', method: 'copy', result: 'won' }).day, 'path.share.copy');
has(F({ e: 'next', mode: 'guess', lang: 'pl', to: 'grid' }).day, 'next.guess.grid');
has(F({ e: 'guide', mode: 'grid', lang: 'pl', auto: true, done: false }).day, 'guide.grid.auto.skip');
has(F({ e: 'lang', mode: 'grid', lang: 'pl', to: 'en' }).day, 'langswitch.en');

// refused
const refused = [
  { e: 'boom', mode: 'grid', lang: 'pl' },
  { e: 'view', mode: 'chess', lang: 'pl', visitor: 'new', days: '0' },
  { e: 'view', mode: 'grid', lang: 'de', visitor: 'new', days: '0' },
  { e: 'finish', mode: 'grid', lang: 'pl', date: '2026-12-01', result: 'draw', tries: 1, score: 1 },
  { e: 'finish', mode: 'guess', lang: 'pl', date: '2026-12-01', result: 'won', tries: 1, score: 3 },
  { e: 'start', mode: 'guess', lang: 'pl', date: '2026-11-11' },
  { e: 'start', mode: 'guess', lang: 'pl', date: '2026-12-03' },
  { e: 'next', mode: 'grid', lang: 'pl', to: 'grid' },
  { e: 'view', mode: 'grid', lang: 'pl', visitor: 'new', days: '0', foo: 1 },
  { e: 'finish', mode: 'path', lang: 'pl', date: '2026-12-01', result: 'won', tries: 6 },
  { e: 'finish', mode: 'grid', lang: 'pl', date: '2026-12-01', result: 'won', tries: 9, score: 10 },
  null
];
for (const b of refused) assert.ok(F(b).error, `should refuse ${JSON.stringify(b)}`);

// postEvent: refused → 400, nothing written
assert.equal((await core.postEvent({ e: 'boom' }, ctx())).status, 400);
assert.equal(store.data.size, 0);

// postEvent from a sendBeacon string body
const fin = { e: 'finish', mode: 'grid', lang: 'pl', date: '2026-12-01', result: 'won', tries: 9, score: 9, secs: 30 };
assert.equal((await core.postEvent(JSON.stringify(fin), ctx())).status, 204);
assert.equal((await core.postEvent(fin, ctx())).status, 204);
await core.postEvent({ e: 'start', mode: 'guess', lang: 'pl', date: '2026-11-20' }, ctx());

// adminEvents: the period's days and the boards, modes in ORDER
{
  const r = (await core.adminEvents({ from: '2026-12-01', to: '2026-12-01' }, ctx())).body;
  assert.equal(r.days.length, 1);
  assert.equal(r.days[0].ev['grid.finish.today.won'], 2);
  assert.deepEqual(Object.keys(r.boards), ['guess', 'path', 'grid']);
  const b = r.boards.grid.find(x => x.date === '2026-12-01');
  assert.equal(b.finish, 2);
  assert.equal(b.tries, 18);
  // the archive board played today is listed too
  assert.equal(r.boards.guess.find(x => x.date === '2026-11-20').start, 1);
  // default period: last 7 days; bad dates refused
  assert.equal((await core.adminEvents({}, ctx())).body.days.length, 7);
  assert.equal((await core.adminEvents({ from: 'x', to: '2026-12-01' }, ctx())).status, 400);
}

// Admin summary (admin-stats.js)
{
  const c = {}; vm.createContext(c);
  vm.runInContext(readFileSync(new URL('../admin-stats.js', import.meta.url), 'utf8') + '\n;globalThis.S = STATS_SUMMARY;', c);
  const S = c.S;
  // empty period: no percentages, a "no data" sentence
  let r = S.summarize({ from: '2026-11-25', to: '2026-12-01', days: [], boards: { guess: [], path: [], grid: [] } });
  assert.ok(r.funnel.grid.every(s => s.pct === null));
  assert.deepEqual([...r.sentences], ['Brak danych w tym okresie.']);
  // funnel: % of the previous step
  const ev = { 'grid.view.new': 40, 'grid.view.returning': 60, 'grid.start.today': 60, 'grid.finish.today.won': 30, 'grid.finish.today.lost': 20, 'grid.share.copy': 5 };
  r = S.summarize({ from: '2026-12-01', to: '2026-12-01', days: [{ date: '2026-12-01', ev }], boards: { guess: [], path: [], grid: [] } });
  assert.deepEqual([...r.funnel.grid.map(s => s.pct)], [100, 60, 83, 60, 10]);
  assert.equal(r.totals.newPct, 40);
  // puzzles: 40% won against an average of 60 → hard; under 20 games → low data, no label; typical time = median bucket
  const b = (date, finish, won, extra = {}) => ({ date, start: finish, finish, won, tries: finish * 3, ...extra });
  r = S.summarize({ from: '2026-11-29', to: '2026-12-01', days: [], boards: { guess: [b('2026-12-01', 100, 40, { 'time.<1m': 10, 'time.2-5m': 60, 'time.5-10m': 30 }), b('2026-11-30', 100, 80), b('2026-11-29', 100, 60), b('2026-11-28', 10, 1)], path: [], grid: [] } });
  const L = Object.fromEntries(r.boards.guess.list.map(x => [x.date, x]));
  assert.equal(r.boards.guess.avgWinPct, 60);
  assert.equal(L['2026-12-01'].label, 'trudna');
  assert.equal(L['2026-11-30'].label, 'łatwa');
  assert.equal(L['2026-11-29'].label, 'normalna');
  assert.equal(L['2026-11-28'].label, null); assert.equal(L['2026-11-28'].lowData, true); assert.equal(L['2026-11-28'].archive, true);
  assert.equal(L['2026-12-01'].typicalTime, '2-5m');
  assert.equal(L['2026-12-01'].avgTries, 3);
}

console.log('events: all checks passed');
