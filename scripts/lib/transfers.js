// Transfers announced but not (fully) on Leaguepedia yet — data/pending-transfers.json, kept by hand (off-season:
// from Sheep Esports' transfer hubs, with Leaguepedia/GCD contracts for the empty roles). Every game reads them:
//   LoL Grid (build-player-db.js)   the new organization counts as a team the player played for; its major league too
//   Career Path (build-careers.js)  the new organization becomes the current (last) circle
//   Guess the Pro (build-guess-pool.js)  current team, league (entry.league when given) and role (entry.role)
// Entry: { player: id from players.json, team: the new team as Leaguepedia names it ('' = free agent),
//          from: what Leaguepedia's profile showed when the entry was added ('' = no team), until: last day it counts
//          (YYYY-MM-DD), league?: "LCK"… for Guess the Pro when the team has no recent domestic games (OpTic 2027),
//          role?: Guess the Pro's position after a role swap (Impact: support), source,
//          new?: { page, nick, name, nat, role } for a player not in players.json yet (a debut in a major league):
//          his Leaguepedia profile (page, real name, nationality) and position, copied in by hand when adding him }.
// An entry stays while it counts, also once Leaguepedia's profile shows the new team: the Grid only learns the team
// from tournament rosters, so it needs the entry until the new season's first games (`until`). It is dropped when
// `until` has passed or when Leaguepedia shows a third team (the move fell through).
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './puzzles.js';

export const TRANSFERS_FILE = path.join(ROOT, 'data', 'pending-transfers.json');
export const MAJOR_LEAGUES = ['LCK', 'LPL', 'LEC', 'LCS'];
const today = () => new Date().toISOString().slice(0, 10);

export async function readTransfers() {
  try { return JSON.parse(await readFile(TRANSFERS_FILE, 'utf8')); } catch { return { transfers: [] }; }
}

/**
 * Entries that count now. lpTeamOf(playerId) → the team on the player's Leaguepedia profile ('' = none), or
 * undefined when unknown (then only `until` is checked); sameOrg(a, b) compares two team names ('' equals '').
 * Returns { live, dropped: [{ tr, why }] }.
 */
export function liveTransfers(transfers, { lpTeamOf = () => undefined, sameOrg = (a, b) => a === b, date = today() } = {}) {
  const live = [], dropped = [];
  for (const tr of transfers || []) {
    const now = lpTeamOf(tr.player);
    if (tr.until && date > tr.until) dropped.push({ tr, why: `wygasł ${tr.until}` });
    else if (now !== undefined && !sameOrg(now, tr.team) && !sameOrg(now, tr.from || '')) dropped.push({ tr, why: `nie doszedł do skutku (Leaguepedia: ${now || 'bez drużyny'})` });
    else live.push(tr);
  }
  return { live, dropped };
}

/** Saves the file without the dropped entries (the ones naming an unknown player stay, to be fixed by hand). */
export async function dropTransfers(file, dropped) {
  if (!dropped.length) return;
  const gone = new Set(dropped.map(d => d.tr));
  await writeFile(TRANSFERS_FILE, JSON.stringify({ ...file, transfers: file.transfers.filter(t => !gone.has(t)) }, null, 2) + '\n');
}

/**
 * players.json entry for a newcomer (entry.new), before applyToPlayer gives him the team and league; an id that is
 * already taken (a different player) gets none — the entry is then skipped.
 */
export function newPlayerOf(tr) {
  const n = tr.new;
  return {
    id: tr.player, nick: n.nick, name: n.name || '', wikiPage: n.page, retired: false, coach: false, nationality: n.nat || '',
    ...(n.role ? { role: n.role, roles: [n.role] } : {}),
    teams: [], leagues: [], trophies: [], teammates: [], tournaments: 0
  };
}

/**
 * LoL Grid: players.json entry `p` gets the new organization (org: { id, league } from teams.json) and, for a major
 * league, the league; a retired player who signed again counts as active. Returns true when something changed.
 */
export function applyToPlayer(p, tr, org) {
  if (!tr.team || !org) return false;
  let changed = false;
  if (!p.teams.includes(org.id)) { p.teams = [...p.teams, org.id].sort(); changed = true; }
  if (MAJOR_LEAGUES.includes(org.league) && !p.leagues.includes(org.league)) { p.leagues = [...p.leagues, org.league].sort(); changed = true; }
  if (p.retired) { p.retired = false; changed = true; }
  return changed;
}

/**
 * Career Path: careers.json path of one player (tier-1 part) ends with the new organization (org: { id, name, short,
 * league } from teams.json) when it is a major-league team; the stint before it closes today. A free agent's path
 * stays as it is. Returns the (possibly new) path.
 */
export function applyToCareer(career, tr, org, date = today()) {
  if (!tr.team || !org || !MAJOR_LEAGUES.includes(org.league)) return career;
  const last = career.at(-1);
  if (last?.org === org.id) return last.to ? [...career.slice(0, -1), { ...last, to: '' }] : career;   // stays: still current
  const closed = career.map((t, i) => (i === career.length - 1 && !t.to ? { ...t, to: date } : t));
  return [...closed, { id: org.id, org: org.id, name: org.name, t1: true, from: date, to: '', short: org.short || '' }];
}
