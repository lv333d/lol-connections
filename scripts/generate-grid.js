// Generates daily LoL Grid 3x3 boards: grid/YYYY-MM-DD.json + grid/index.json.
// Usage: npm run generate-grid [-- --date=2026-10-18] [-- --days=14] [-- --force] [-- --min=2]
//   --date   first day to generate (default: today in UTC — boards roll over at 00:00 UTC)
//   --days   how many consecutive days to generate (default 1)
//   --force  overwrite boards that already exist (by default existing days are kept, so players' boards never change)
//   --min    minimum valid players per cell (default 2; the hard requirement is ≥ 1)
//   --variant  extra seed text: with --force it draws a different board for the same day (the admin panel's
//              "generate a new one" uses it); without it a day always gets the same board
//   --recompute  for existing boards in the range: keep the conditions, recompute the answers from the current
//                database (use after fixing data, so a live board accepts every correct player)
// Each board is seeded by its date (+ --variant), so re-running with the same database reproduces the same board.
// Board numbers (#N in shared results) follow date order and are renumbered after every run.
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, DATE_RE } from './lib/puzzles.js';
import { matches, conditionKey, hasDistinctAssignment, boardAnswers } from './lib/grid-conditions.js';

const GRID_DIR = path.join(ROOT, 'grid');
const MAX_ATTEMPTS = 20000;
// Cells with more valid answers than this are too trivial (e.g. "retired × LEC").
const MAX_PER_CELL = 120;
// Condition pairs that nearly imply each other make a pointless cell (almost every coach is a retired player).
const REDUNDANT_PAIRS = new Set(['coach|retired', 'retired|coach']);
// A position with a league, retired or coach gives a cell with ~100 answers ("bot × LCS"): never paired.
['league', 'retired', 'coach'].forEach(k => REDUNDANT_PAIRS.add(`role|${k}`).add(`${k}|role`));
// Nationality × home league is too obvious: never Korean × LCK or Chinese × LPL; American × LCS only when
// no other board can be found for the day. The same goes for a team from that league (Korean × T1).
const FORBIDDEN_CELLS = new Set(['nationality:kr|league:LCK', 'nationality:cn|league:LPL']);
const LAST_RESORT_CELLS = new Set(['nationality:us|league:LCS']);
// A nationality becomes a condition only when this many players share it.
const MIN_NATIONALITY_PLAYERS = 12;
// Nationality weights: Korea comes up anyway (a third of the database is Korean, and Korean answers fit most cells),
// so it is drawn less, and the smaller countries more (they also fail the cell minimum more often).
const KOREA_WEIGHT = 0.6;
const nationalityWeight = n => Math.min(1.2, 0.3 + n / 60);
// Positions (top, jungle…): a player's main one counts for the minimum, any played in 2+ tournaments is an answer.
const ROLES = ['top', 'jungle', 'mid', 'bot', 'support'];
const ROLE_WEIGHT = 0.35;
const TEAM_POOL_SIZE = 40;
// LPL has many big but little-known organizations (LGD, OMG, Rare Atom…): only these LPL teams get the normal
// weight, the rest are drawn rarely and at most one per board. Listed teams also join the pool when they fall
// outside the TEAM_POOL_SIZE biggest organizations.
const WELL_KNOWN_LPL = new Set(['edward-gaming', 'royal-never-give-up', 'invictus-gaming', 'jd-gaming', 'bilibili-gaming',
  'top-esports', 'funplus-phoenix', 'weibo-gaming', 'lng-esports', 'team-we']);
const OBSCURE_LPL_WEIGHT = 0.3;
const MAX_OBSCURE_PER_BOARD = 1;
// At most this many teams from one home league, so a board doesn't turn into "LCK teams only".
const MAX_TEAMS_PER_LEAGUE = 2;
// "Team × league" is trivial when most of the team's people played in that league (T1 × LCK is every T1 player).
const MAX_TEAM_LEAGUE_OVERLAP = 0.5;
const ANCHOR_POOL_SIZE = 60;

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const FORCE = process.argv.includes('--force');
const RECOMPUTE = process.argv.includes('--recompute');
const MIN_PER_CELL = Math.max(1, Number(arg('min')) || 2);
const DAYS = Math.max(1, Number(arg('days')) || 1);
const START = arg('date') || new Date().toISOString().slice(0, 10);
const VARIANT = arg('variant') || '';
if (!DATE_RE.test(START)) throw new Error('--date musi mieć format YYYY-MM-DD');

/* ---------- seeded RNG ---------- */

function seedFrom(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return h >>> 0;
}

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

/* ---------- condition pool ---------- */

/** team id → ids of the teams it absorbs in the Grid (data/team-overrides.json gridAlso). */
export function readGridAlso() {
  return JSON.parse(readFileSync(path.join(ROOT, 'data', 'team-overrides.json'), 'utf8')).gridAlso || {};
}

/** A team condition: its display data, plus the absorbed teams (`also`, answers only) and their names as former names. */
export function teamCondition(t, teams, gridAlso = readGridAlso()) {
  const also = (gridAlso[t.id] || []).map(id => teams.find(x => x.id === id)).filter(Boolean);
  const aliases = [...(t.aliases || []).slice(0, 6), ...also.flatMap(a => [a.name, ...(a.aliases || [])])];
  return { kind: 'team', id: t.id, label: t.name, short: t.short, aliases, ...(also.length ? { also: also.map(a => a.id) } : {}) };
}

export function buildPool(players, teams, gridAlso = readGridAlso()) {
  const pool = [];
  for (const id of ['LCK', 'LPL', 'LEC', 'LCS', 'LTA']) pool.push({ cond: { kind: 'league', id }, weight: 2 });
  // An absorbed team (Samsung Galaxy → Gen.G) is never a condition of its own; its players count only as answers.
  const absorbed = new Set(Object.values(gridAlso).flat());
  teams.filter(t => !absorbed.has(t.id)).filter((t, i) => i < TEAM_POOL_SIZE || WELL_KNOWN_LPL.has(t.id)).forEach(t => {
    const obscure = t.league === 'LPL' && !WELL_KNOWN_LPL.has(t.id);
    pool.push({
      cond: teamCondition(t, teams, gridAlso),
      homeLeague: t.league,
      obscure,
      weight: obscure ? OBSCURE_LPL_WEIGHT : 1.5
    });
  });
  pool.push({ cond: { kind: 'coach' }, weight: 2 });
  pool.push({ cond: { kind: 'retired' }, weight: 2 });
  for (const id of ['worlds', 'msi', 'first-stand']) pool.push({ cond: { kind: 'trophy', id }, weight: 1.5 });
  const nationalities = Object.entries(Object.groupBy(players.filter(p => p.nationality), p => p.nationality))
    .filter(([, ps]) => ps.length >= MIN_NATIONALITY_PLAYERS);
  nationalities.forEach(([id, ps]) => pool.push({ cond: { kind: 'nationality', id }, weight: id === 'kr' ? KOREA_WEIGHT : nationalityWeight(ps.length) }));
  ROLES.forEach(id => pool.push({ cond: { kind: 'role', id }, weight: ROLE_WEIGHT }));
  // Anchors are players: "on a team with BigWei" would really mean "coached by".
  players.filter(p => !p.coachOnly).sort((a, b) => b.tournaments - a.tournaments).slice(0, ANCHOR_POOL_SIZE)
    .forEach(p => pool.push({ cond: { kind: 'teammate', playerId: p.id, label: p.nick }, weight: 0.4 }));

  // Precompute matching player ids per condition; drop conditions nobody satisfies.
  for (const e of pool) e.ids = new Set(players.filter(p => matches(p, e.cond)).map(p => p.id));
  return pool.filter(e => e.ids.size >= 3);
}

function weightedPick(rng, pool) {
  const total = pool.reduce((s, e) => s + e.weight, 0);
  let r = rng() * total;
  for (const e of pool) if ((r -= e.weight) <= 0) return e;
  return pool[pool.length - 1];
}

// Per-board variety limits: how many conditions of one kind may appear on the whole board.
const KIND_LIMITS = { league: 2, team: 4, coach: 1, retired: 1, trophy: 2, teammate: 2, nationality: 2, role: 1 };

function drawAxes(rng, pool) {
  const chosen = [];
  const keys = new Set();
  const perKind = {};
  for (let guard = 0; chosen.length < 6 && guard < 200; guard++) {
    const e = weightedPick(rng, pool);
    const k = conditionKey(e.cond);
    if (keys.has(k) || (perKind[e.cond.kind] || 0) >= KIND_LIMITS[e.cond.kind]) continue;
    if (e.obscure && chosen.filter(c => c.obscure).length >= MAX_OBSCURE_PER_BOARD) continue;
    if (e.homeLeague && chosen.filter(c => c.homeLeague === e.homeLeague).length >= MAX_TEAMS_PER_LEAGUE) continue;
    keys.add(k);
    perKind[e.cond.kind] = (perKind[e.cond.kind] || 0) + 1;
    chosen.push(e);
  }
  if (chosen.length < 6 || !perKind.team) return null; // every board features at least one team
  // Shuffle so that same-kind conditions are spread over both axes.
  for (let i = chosen.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [chosen[i], chosen[j]] = [chosen[j], chosen[i]]; }
  return { rows: chosen.slice(0, 3), cols: chosen.slice(3) };
}

function isTeamInOwnLeague(team, league) {
  if (team.cond.kind !== 'team' || league.cond.kind !== 'league') return false;
  if (team.homeLeague === league.cond.id) return true;
  const inLeague = [...team.ids].filter(id => league.ids.has(id)).length;
  return inLeague / team.ids.size > MAX_TEAM_LEAGUE_OVERLAP;
}

/**
 * Solvability check: every cell has between MIN_PER_CELL and MAX_PER_CELL players, no cell pairs
 * redundant conditions or a team with its own league, and the 9 cells can be filled with 9 different players.
 */
function evaluate(axes, byId, allowLastResort) {
  const pairs = axes.rows.flatMap(r => axes.cols.map(c => [r, c]));
  if (pairs.some(([r, c]) => REDUNDANT_PAIRS.has(`${r.cond.kind}|${c.cond.kind}`))) return null;
  if (pairs.some(([r, c]) => isTeamInOwnLeague(r, c) || isTeamInOwnLeague(c, r))) return null;
  // A team also stands for its home league in the nationality rules.
  const keysOf = e => [conditionKey(e.cond), ...(e.homeLeague ? [`league:${e.homeLeague}`] : [])];
  const cellKeys = pairs.flatMap(([r, c]) => keysOf(r).flatMap(a => keysOf(c).flatMap(b => [`${a}|${b}`, `${b}|${a}`])));
  if (cellKeys.some(k => FORBIDDEN_CELLS.has(k) || (!allowLastResort && LAST_RESORT_CELLS.has(k)))) return null;
  const answers = axes.rows.map(r => axes.cols.map(c => {
    const ids = [...r.ids].filter(id => c.ids.has(id));
    return ids.sort((a, b) => byId.get(b).tournaments - byId.get(a).tournaments || a.localeCompare(b));
  }));
  if (answers.flat().some(cell => cell.length < MIN_PER_CELL || cell.length > MAX_PER_CELL)) return null;
  if (!hasDistinctAssignment(answers)) return null;
  return answers;
}

export function generateBoard(date, pool, byId, variant = '') {
  const rng = mulberry32(seedFrom('lol-grid:' + date + (variant ? ':' + variant : '')));
  for (const allowLastResort of [false, true]) {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const axes = drawAxes(rng, pool);
      if (!axes) continue;
      const answers = evaluate(axes, byId, allowLastResort);
      if (answers) return { rows: axes.rows.map(e => e.cond), cols: axes.cols.map(e => e.cond), answers, attempt };
    }
  }
  return null;
}

/* ---------- files ---------- */

export async function listGridDates() {
  try { return (await readdir(GRID_DIR)).map(f => f.replace(/\.json$/, '')).filter(d => DATE_RE.test(d)).sort(); }
  catch { return []; }
}

/** Renumbers boards #1… in date order (a deleted or regenerated day must not leave gaps) and writes grid/index.json. */
export async function rebuildGridManifest() {
  const boards = [];
  let next = 1;
  for (const date of await listGridDates()) {
    const file = path.join(GRID_DIR, `${date}.json`);
    const b = JSON.parse(await readFile(file, 'utf8'));
    if (b.boardId !== next) await writeFile(file, JSON.stringify({ ...b, boardId: next }) + '\n');
    boards.push({ date, boardId: next++ });
  }
  await writeFile(path.join(GRID_DIR, 'index.json'), JSON.stringify({ boards }, null, 2) + '\n');
}

const addDays = (date, n) => { const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const describe = c => c.kind === 'teammate' ? `teammate:${c.playerId}` : c.id ? `${c.kind}:${c.id}` : c.kind;

async function main() {
  const players = JSON.parse(await readFile(path.join(ROOT, 'data', 'players.json'), 'utf8'));
  const teams = JSON.parse(await readFile(path.join(ROOT, 'data', 'teams.json'), 'utf8'));
  const byId = new Map(players.map(p => [p.id, p]));
  const pool = buildPool(players, teams);
  console.log(`Pula warunków: ${pool.length} (min. ${MIN_PER_CELL} graczy na pole)`);

  await mkdir(GRID_DIR, { recursive: true });
  const existing = new Map();
  for (const d of await listGridDates()) existing.set(d, JSON.parse(await readFile(path.join(GRID_DIR, `${d}.json`), 'utf8')).boardId);
  let nextId = Math.max(0, ...existing.values()) + 1;
  let failed = 0;

  for (let i = 0; i < DAYS; i++) {
    const date = addDays(START, i);
    if (existing.has(date) && RECOMPUTE) {
      const file = path.join(GRID_DIR, `${date}.json`);
      const board = JSON.parse(await readFile(file, 'utf8'));
      const answers = boardAnswers(board.rows, board.cols, players);
      // Conditions stay; the board must still be solvable with the current data.
      if (answers.flat().some(cell => cell.length < 1) || !hasDistinctAssignment(answers)) {
        failed++;
        console.error(`✗ ${date}: po przeliczeniu plansza nie jest rozwiązywalna — zostawiam starą wersję`);
        continue;
      }
      const before = board.answers.flat(2).length;
      // Team display data (name, short, former names) may have changed with the database.
      const teamById = new Map(teams.map(t => [t.id, t]));
      const refresh = c => (c.kind === 'team' && teamById.has(c.id) ? teamCondition(teamById.get(c.id), teams) : c);
      await writeFile(file, JSON.stringify({ ...board, rows: board.rows.map(refresh), cols: board.cols.map(refresh), answers }) + '\n');
      console.log(`↻ ${date} #${board.boardId}: odpowiedzi ${before} → ${answers.flat(2).length}`);
      continue;
    }
    if (existing.has(date) && !FORCE) { console.log(`· ${date} już istnieje (#${existing.get(date)}), pomijam`); continue; }
    const result = generateBoard(date, pool, byId, VARIANT);
    if (!result) { failed++; console.error(`✗ ${date}: nie znaleziono rozwiązywalnej planszy w ${MAX_ATTEMPTS} próbach`); continue; }
    const boardId = existing.get(date) ?? nextId++;
    // The board was picked on main teams only; the stored answers also accept academy players.
    const board = { date, boardId, rows: result.rows, cols: result.cols, answers: boardAnswers(result.rows, result.cols, players) };
    await writeFile(path.join(GRID_DIR, `${date}.json`), JSON.stringify(board) + '\n');
    const counts = board.answers.map(r => r.map(c => c.length).join('/')).join(' | ');
    console.log(`✓ ${date} #${boardId} (próba ${result.attempt})\n    wiersze: ${result.rows.map(describe).join(', ')}\n    kolumny: ${result.cols.map(describe).join(', ')}\n    graczy na pole: ${counts}`);
  }
  await rebuildGridManifest();
  if (failed) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error('✗ ' + e.message); process.exitCode = 1; });
}
