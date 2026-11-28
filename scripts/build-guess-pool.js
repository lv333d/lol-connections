// Builds data/guess-players.json for "Guess the Pro" from data/players.json plus a few Leaguepedia queries.
// Usage: npm run build-guess [-- --fresh]     (run after build-players; --fresh ignores the response cache)
//
// Pool: players (never coaches) who played at MIN_INTL+ international events (Worlds, MSI, First Stand) for a team from
// one of the five major leagues (LCK, LPL, LEC, LCS, LTA) — a team counts as major for an event when it played in
// a major league that same year, so minor-region teams (PCS, VCS, CBLOL before 2025, LCP…) don't make the pool.
// Per player:
//   nat      nationality (ISO code, from players.json)
//   nats     every nationality, the primary one first — only for players with more than one (Bwipo: be, br)
//   team     current team { id, name, short } — the team on the player's Leaguepedia profile, null when retired or
//            a free agent
//   league   the team's league when it is one of the five majors ("LCK"…), "other" for any other team (ERL, minor
//            region, academy, college…), null without a team; leagueName: the other league's name ("LFL"), shown
//            in the tooltip — where the team played last in the past CURRENT_MONTHS (official domestic leagues)
//   role     position: the most frequent one on their rosters (top, jungle, mid, bot, support)
//   orgs     organizations they played for (names from data/teams.json, never coaching) — a guess who shares one
//            with the answer gets a yellow team cell
//   leagues  major leagues they played in as a player ("LCK"…) — a guess whose current league is one of the
//            answer's past leagues gets a yellow league cell
//   titles   international titles won as a player (each Worlds / MSI / First Stand counted)
//   debut    first year on a major-league roster as a player
//   with     pool players they shared a roster with as players (players.json teammates minus via-coaching)
//   intl     international events played (for the daily pick and the search order)
//   retired  true for retired players (drawn less often)
//   retiredIn  retired players: last year in a tier-1 league as a player (none = still active)
//   noDraw   true for retired Korean and Chinese players without international titles and the retired players in
//            NO_DRAW_RETIRED: guessable, never drawn
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, slugify } from './lib/puzzles.js';
import { cargoQuery, cargoStr } from './lib/leaguepedia.js';
import { buildPathPool } from './build-careers.js';

const DATA_DIR = path.join(ROOT, 'data');
const fresh = process.argv.includes('--fresh');
const CURRENT_MONTHS = 12;

// Same league names as build-player-db.js.
const MAJOR = {
  LCK: ['LoL Champions Korea', 'LoL The Champions'],
  LPL: ['Tencent LoL Pro League'],
  LEC: ['LoL EMEA Championship', 'Europe League Championship Series'],
  LCS: ['League of Legends Championship Series', 'North America League Championship Series', 'League of Legends Championship of The Americas North'],
  LTA: ['League of Legends Championship of The Americas', 'League of Legends Championship of The Americas South']
};
const INTERNATIONAL = ['World Championship', 'Mid-Season Invitational', 'First Stand'];
const TITLE_EVENTS = [
  "(TR.OverviewPage LIKE '____ Season World Championship' OR TR.OverviewPage LIKE 'Season _ World Championship')",
  "TR.OverviewPage LIKE '% Mid-Season Invitational'",
  "TR.OverviewPage LIKE '% First Stand'"
];
// Official but not a team's own league: international events and the European cross-league tournaments.
const NOT_DOMESTIC = [...INTERNATIONAL, 'European Masters', 'EMEA Masters'];
const event = r => r.Page.split('/')[0];
const INTL_EVENT = /(Season World Championship|Season \d World Championship|Mid-Season Invitational|First Stand)$/;
// Guessable and drawn players alike: at least this many international events (known players only).
const MIN_INTL = 2;
const MAJOR_OF = new Map(Object.entries(MAJOR).flatMap(([id, names]) => names.map(n => [n, id])));
const isCoachRole = role => /coach/i.test(role || '');
const isStaff = role => !role || /analyst|manager|owner|staff/i.test(role);
const asPlayer = r => !isCoachRole(r.Role) && !isStaff(r.Role);
const pageKey = link => link.charAt(0).toUpperCase() + link.slice(1);
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const step = msg => console.log(`\n▶ ${msg}`);

const db = JSON.parse(await readFile(path.join(DATA_DIR, 'players.json'), 'utf8'));
const teams = JSON.parse(await readFile(path.join(DATA_DIR, 'teams.json'), 'utf8'));
const overrides = JSON.parse(await readFile(path.join(DATA_DIR, 'team-overrides.json'), 'utf8'));

// Leaguepedia team name → organization (teams.json lists every former name as an alias).
const orgByName = new Map();
for (const t of teams) [t.page, t.name, ...t.aliases].forEach(n => orgByName.set(n.toLowerCase(), t));
for (const [org, names] of Object.entries(overrides.merge || {})) {
  const t = orgByName.get(org.toLowerCase());
  if (t) names.forEach(n => orgByName.set(n.toLowerCase(), t));
}
const orgOf = name => orgByName.get((name || '').toLowerCase());
const orgKey = name => orgOf(name)?.id || slugify(name);

// Roster link → player (players.json keeps canonical wiki pages; links can be redirects).
const byPage = new Map(db.map(p => [p.wikiPage.toLowerCase(), p]));
const redirects = new Map();
async function resolveLinks(links) {
  const unknown = [...new Set(links.map(pageKey))].filter(l => !byPage.has(l.toLowerCase()) && !redirects.has(l.toLowerCase()));
  for (const batch of chunk(unknown, 150)) {
    (await cargoQuery({ tables: 'PlayerRedirects', fields: 'AllName,OverviewPage', where: `AllName IN (${batch.map(cargoStr).join(',')})`, fresh }))
      .forEach(r => redirects.set(r.AllName.toLowerCase(), r.OverviewPage.toLowerCase()));
    batch.forEach(l => { if (!redirects.has(l.toLowerCase())) redirects.set(l.toLowerCase(), null); });
  }
}
const playerOf = link => {
  const k = pageKey(link).toLowerCase();
  return byPage.get(k) || byPage.get(redirects.get(k) || '');
};

step('Składy: ligi główne i turnieje międzynarodowe (z rokiem)');
const rows = await cargoQuery({
  tables: 'TournamentPlayers=TP,Tournaments=T',
  joinOn: 'TP.OverviewPage=T.OverviewPage',
  fields: 'TP.Team=Team,TP.Link=Link,TP.Role=Role,TP.OverviewPage=Page,T.League=League,T.Year=Year',
  where: `T.League IN (${[...MAJOR_OF.keys(), ...INTERNATIONAL].map(cargoStr).join(',')}) AND T.TournamentLevel='Primary'`
    + ' AND TP.Link IS NOT NULL AND TP.Team IS NOT NULL',
  orderBy: 'TP.OverviewPage,TP.Team',
  fresh
});
console.log(`  ${rows.length} wierszy`);
await resolveLinks(rows.map(r => r.Link));

// Organization × year in a major league → that year's international rosters of the organization are major.
const majorYears = new Set(rows.filter(r => MAJOR_OF.has(r.League)).map(r => `${orgKey(r.Team)}|${r.Year}`));
const info = new Map(); // player id → { debut, last, intl: Set<page>, rosters }
const get = p => info.get(p.id) || info.set(p.id, { debut: 0, last: 0, intl: new Set(), rosters: [] }).get(p.id);
for (const r of rows) {
  if (!asPlayer(r)) continue;
  const p = playerOf(r.Link);
  if (!p) continue;
  const i = get(p);
  i.rosters.push(r);
  if (MAJOR_OF.has(r.League)) { i.debut = i.debut ? Math.min(i.debut, +r.Year) : +r.Year; i.last = Math.max(i.last, +r.Year); }
  // Only the events themselves: Leaguepedia files regional qualifiers ("NA LCS/2015 Season/Regional Finals") under
  // the World Championship league too.
  else if (INTL_EVENT.test(event(r)) && majorYears.has(`${orgKey(r.Team)}|${r.Year}`)) i.intl.add(event(r));
}
const pool = db.filter(p => !p.coachOnly && info.get(p.id)?.intl.size >= MIN_INTL && info.get(p.id).debut);
const inPool = new Set(pool.map(p => p.id));
console.log(`  pula: ${pool.length} graczy`);

step('Tytuły międzynarodowe');
const winners = [];
for (const where of TITLE_EVENTS) {
  (await cargoQuery({ tables: 'TournamentResults=TR', fields: 'TR.OverviewPage=Page,TR.Team=Team', where: `${where} AND TR.Place_Number=1 AND TR.Team IS NOT NULL AND TR.Team != ''`, fresh }))
    .forEach(r => winners.push(r));
}
const titles = new Map();
for (const p of pool) {
  const won = new Set();
  for (const r of info.get(p.id).rosters) {
    const w = winners.find(w => (r.Page === w.Page || r.Page.startsWith(w.Page + '/')) && orgKey(r.Team) === orgKey(w.Team));
    if (w) won.add(w.Page);
  }
  titles.set(p.id, won.size);
}
console.log(`  zwycięzców: ${winners.length}; graczy z tytułem: ${[...titles.values()].filter(Boolean).length}`);
// Retired Korean and Chinese players without an international title are too obscure to be the daily answer; they
// stay guessable, only the daily pick skips them (noDraw).
// …and these retired players, picked by hand: guessable, but too little known today to be the answer of the day.
const NO_DRAW_RETIRED = ['acorn', 'amazingj', 'balls', 'looper', 'korol', 'jesiz', 'cryin', 'darshan', 'froggen', 'duke-lee-ho-seong',
  'dyrus', 'hjarnan', 'imp', 'lemonnation', 'letme', 'smoothie', 'pobelter', 'pawn', 'spirit', 'stixxay', 'svenskeren', 'tabzz', 'wickd'];
const noDraw = new Set(pool.filter(p => p.retired && (['kr', 'cn'].includes(p.nationality) && !titles.get(p.id) || NO_DRAW_RETIRED.includes(p.id))).map(p => p.id));
console.log(`  nie do losowania (emeryci z Korei i Chin bez trofeów + lista NO_DRAW_RETIRED): ${noDraw.size}`);

step('Obecna drużyna (pole „Team” profilu na Leaguepedii) i jej liga');
// The profile's current team is what Leaguepedia shows ("Team" in the infobox; empty for free agents). The latest
// roster says too little: a free agent's last team (Rekkles, Witchcraft) would still count.
const currentTeam = new Map(); // player id → Leaguepedia team name
for (const batch of chunk(pool.map(p => p.wikiPage), 150)) {
  (await cargoQuery({ tables: 'Players', fields: 'OverviewPage,Team', where: `OverviewPage IN (${batch.map(cargoStr).join(',')})`, fresh }))
    .forEach(r => { const p = byPage.get(r.OverviewPage.toLowerCase()); if (p && r.Team) currentTeam.set(p.id, r.Team); });
}

// Transfers announced but not on Leaguepedia yet (data/pending-transfers.json, kept by hand): the new team counts as
// the current one while Leaguepedia still shows what it showed when the entry was added (`from`, '' = free agent),
// until `until` (YYYY-MM-DD). Each run drops an entry Leaguepedia has caught up with — the player is on the new team
// (confirmed) or on any other (the move fell through: Leaguepedia's team counts again) — and an expired one.
const PENDING_FILE = path.join(DATA_DIR, 'pending-transfers.json');
let pending = null;
try { pending = JSON.parse(await readFile(PENDING_FILE, 'utf8')); } catch { /* no file: nothing pending */ }
if (pending?.transfers?.length) {
  const today = new Date().toISOString().slice(0, 10);
  const nickOf = new Map(pool.map(p => [p.id, p.nick]));
  const keep = [];
  for (const tr of pending.transfers) {
    const who = nickOf.get(tr.player) || tr.player;
    const now = currentTeam.get(tr.player) || '';
    if (!nickOf.has(tr.player)) console.log(`  ⚠ oczekujący transfer: ${tr.player} — nie ma takiego gracza w puli, pomijam`);
    else if (now && orgKey(now) === orgKey(tr.team)) console.log(`  ✓ transfer potwierdzony na Leaguepedii: ${who} → ${tr.team} (usuwam z listy)`);
    else if (orgKey(now || '-') !== orgKey(tr.from || '-')) console.log(`  ✗ transfer nie doszedł do skutku: ${who} → ${tr.team}; Leaguepedia: ${now || 'bez drużyny'} (usuwam z listy)`);
    else if (tr.until && today > tr.until) console.log(`  ⌛ transfer wygasł ${tr.until}: ${who} → ${tr.team} (usuwam z listy)`);
    else {
      currentTeam.set(tr.player, tr.team);
      console.log(`  ⇢ oczekujący transfer: ${who} → ${tr.team} (Leaguepedia: ${now || 'bez drużyny'})`);
      keep.push(tr);
      continue;
    }
    if (!nickOf.has(tr.player)) keep.push(tr);   // a typo stays in the file to be fixed, not silently lost
  }
  if (keep.length !== pending.transfers.length) {
    await writeFile(PENDING_FILE, JSON.stringify({ ...pending, transfers: keep }, null, 2) + '\n');
  }
}

// The team's league: where it played last in the past CURRENT_MONTHS (official domestic leagues only — no
// showmatches, streamer cups, EWC, Demacia Cup or cross-league events), from the rosters of the team's name.
const since = new Date();
since.setUTCMonth(since.getUTCMonth() - CURRENT_MONTHS);
const sinceStr = since.toISOString().slice(0, 10);
const teamNames = [...new Set([...currentTeam.values()])];
const lastLeague = new Map(); // org key → { league, start }
for (const batch of chunk(teamNames, 60)) {
  const names = [...new Set(batch.flatMap(n => { const o = orgOf(n); return o ? [n, o.page, o.name, ...o.aliases] : [n]; }))];
  const recent = await cargoQuery({
    tables: 'TournamentPlayers=TP,Tournaments=T,Leagues=L',
    joinOn: 'TP.OverviewPage=T.OverviewPage,T.League=L.League',
    fields: 'TP.Team=Team,T.League=League,L.League_Short=Short,T.DateStart=Start,T.TournamentLevel=Level',
    where: `TP.Team IN (${names.map(cargoStr).join(',')}) AND T.DateStart >= '${sinceStr}'`
      + ` AND L.IsOfficial='Yes' AND L.Region != 'International' AND T.League NOT IN (${NOT_DOMESTIC.map(cargoStr).join(',')})`,
    groupBy: 'TP.Team,T.OverviewPage',
    fresh
  });
  for (const r of recent) {
    if (/showmatch|qualifier/i.test(r.Level || '')) continue;
    const k = orgKey(r.Team), cur = lastLeague.get(k);
    if (!cur || r.Start > cur.start || (r.Start === cur.start && MAJOR_OF.has(r.League))) lastLeague.set(k, { league: MAJOR_OF.get(r.League) || r.Short || r.League, start: r.Start });
  }
}
const active = pool.filter(p => !p.retired && currentTeam.has(p.id));
console.log(`  z obecną drużyną: ${active.length}; bez ligi: ${active.filter(p => !lastLeague.has(orgKey(currentTeam.get(p.id)))).map(p => `${p.nick} (${currentTeam.get(p.id)})`).join(', ') || '—'}`);
console.log(`  ligi: ${Object.entries(Object.groupBy(active, p => lastLeague.get(orgKey(currentTeam.get(p.id)))?.league || '?')).map(([l, v]) => `${l} ${v.length}`).sort().join(', ')}`);

const ROLES = { top: 'top', jungle: 'jungle', mid: 'mid', bot: 'bot', 'ad carry': 'bot', adc: 'bot', support: 'support' };
/** Every position the player played (players.json `roles`: 2+ tournaments) — only when there are several: the role tile
 *  turns yellow when the guess's position is one of them. */
function rolesField(p, role) {
  const all = [...new Set([...(p.roles || []), ...(role ? [role] : [])])].sort();
  return all.length > 1 ? { roles: all } : {};
}
/** Most frequent position on the player's rosters; a multi-role entry ("Mid,Bot") counts its first role. */
function roleOf(rosters) {
  const count = {};
  for (const r of rosters) {
    const role = ROLES[(r.Role || '').split(',')[0].trim().toLowerCase()];
    if (role) count[role] = (count[role] || 0) + 1;
  }
  return Object.entries(count).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}
const teamName = new Map(teams.map(t => [t.id, t.name]));
/** { league } for a major-league team, { league: 'other', leagueName } otherwise, { league: null } without a team. */
function leagueFields(team) {
  if (!team) return { league: null };
  const league = lastLeague.get(orgKey(team))?.league;
  if (Object.hasOwn(MAJOR, league)) return { league };
  return { league: 'other', ...(league ? { leagueName: league } : {}) };
}

const out = pool.map(p => {
  const i = info.get(p.id);
  const current = !p.retired && currentTeam.get(p.id);
  const org = current && orgOf(current);
  const coached = new Set(p.viaCoaching?.teammates || []);
  return {
    id: p.id, nick: p.nick, name: p.name, nat: p.nationality, ...(p.nationalities?.length > 1 ? { nats: p.nationalities } : {}),
    team: current ? { id: org?.id || slugify(current), name: org?.name || current, short: org?.short || current } : null,
    ...leagueFields(current),
    role: roleOf(i.rosters),
    ...rolesField(p, roleOf(i.rosters)),
    orgs: [...new Set(p.teams.filter(t => !p.viaCoaching?.teams?.includes(t)).map(t => teamName.get(t)).filter(Boolean))].sort(),
    leagues: [...new Set(i.rosters.map(r => MAJOR_OF.get(r.League)).filter(Boolean))].sort(),
    titles: titles.get(p.id), debut: i.debut, intl: i.intl.size,
    // Retired: the last tier-1 year as a player (the "Retired" column); active players have none.
    ...(p.retired && i.last ? { retiredIn: i.last } : {}),
    with: p.teammates.filter(t => !coached.has(t) && inPool.has(t)),
    ...(p.retired ? { retired: true } : {}),
    ...(noDraw.has(p.id) ? { noDraw: true } : {})
  };
}).sort((a, b) => b.intl - a.intl || a.nick.localeCompare(b.nick));

await writeFile(path.join(DATA_DIR, 'guess-players.json'), JSON.stringify(out) + '\n');
// Career Path pool: built on this pool (data/path-players.json).
await buildPathPool();
step('Podsumowanie');
console.log(`  data/guess-players.json: ${out.length} graczy`);
console.log(`  pozycje: ${Object.entries(Object.groupBy(out, p => p.role || '?')).map(([r, v]) => `${r} ${v.length}`).join(', ')}`);
console.log(`  przykłady: ${out.slice(0, 6).map(p => `${p.nick} (${p.nat}, ${p.role}, ${p.league || '—'} ${p.team?.short || '—'}, ${p.titles}🏆, ${p.debut}; ${p.orgs.join('/')})`).join('; ')}`);
