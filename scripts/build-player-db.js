// Builds the LoL Grid player database from Leaguepedia Cargo tables.
// Usage: npm run build-players [-- --fresh]     (--fresh ignores the .cache/leaguepedia response cache)
// Output:
//   data/players.json        full database for scripts (teams, leagues, trophies, teammates)
//   data/players-index.json  slim { id, nick, name } list for the browser search (+ { id, alias } for merged ids)
//   data/teams.json          organizations with merged renames and logo file names
// Which team names form one organization is decided by Leaguepedia renames plus data/team-overrides.json.
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT, slugify } from './lib/puzzles.js';
import { cargoQuery, cargoStr, login } from './lib/leaguepedia.js';
import { buildCareers } from './build-careers.js';
import { readMergeMap, mergePlayers, playerIndex } from './lib/player-merge.js';
import { readTransfers, liveTransfers, applyToPlayer, newPlayerOf, MAJOR_LEAGUES } from './lib/transfers.js';

const DATA_DIR = path.join(ROOT, 'data');
const fresh = process.argv.includes('--fresh');

// Leaguepedia "League" names → our league ids (historical names included).
const LEAGUES = {
  LCK: ['LoL Champions Korea', 'LoL The Champions'],
  LPL: ['Tencent LoL Pro League'],
  LEC: ['LoL EMEA Championship', 'Europe League Championship Series'],
  // LTA North (2025) is the LCS under another name.
  LCS: ['League of Legends Championship Series', 'North America League Championship Series', 'League of Legends Championship of The Americas North'],
  LTA: ['League of Legends Championship of The Americas', 'League of Legends Championship of The Americas South']
};
// Cross-conference LTA events (e.g. Split playoffs) mix North and South teams: North teams count as LCS there too.
const LTA_COMBINED = 'League of Legends Championship of The Americas';
const LTA_NORTH = 'League of Legends Championship of The Americas North';
const INTERNATIONAL = ['World Championship', 'Mid-Season Invitational', 'First Stand'];
const LEAGUE_OF = new Map(Object.entries(LEAGUES).flatMap(([id, names]) => names.map(n => [n, id])));
// The top tier-2 league of each region (Leaguepedia marks every tier-2 league "Secondary", so they're listed by hand):
// rosters there count for the organization's team condition as answers (`academyTeams`: KC in LFL, T1 Esports
// Academy in LCK CL), but never when the generator picks conditions. Lower divisions (LFL Division 2, LCK Academy
// Series, Prime League 1st Division…) and showmatches don't count.
const ACADEMY_LEAGUES = [
  'LCK Challengers League', 'Challengers Korea', 'LoL Development League', 'LoL Secondary Pro League',
  'NA Academy League', 'North American Challengers League', 'North America Challenger Series',
  'European Masters', 'EMEA Masters', 'European Challenger Series',
  'La Ligue Française', 'Prime League Pro Division', 'LVP SuperLiga', 'LVP SuperLiga Orange', 'Ultraliga', 'Rift Legends',
  'Northern League of Legends Championship', 'Elite Series: League of Legends', 'Hitpoint Masters', 'Liga Portuguesa',
  'Hellenic Legends League', 'Arabian League', 'Turkish Championship League'
];
// An academy team named after its organization plus a short suffix ("T1 Esports Academy", "Fnatic TQ", "Karmine Corp Blue").
const ACADEMY_SUFFIX = /^[\s.\-]+\S+(\s\S+){0,2}$/;

// Winners are read from TournamentResults of the top-level event page.
const TROPHY_EVENTS = [
  // Riot's Worlds only: "2014 Season World Championship" and the older "Season 3 World Championship"
  // (a looser pattern also matches IEM and national-team "World Championship" events).
  { trophy: 'worlds', where: "(TR.OverviewPage LIKE '____ Season World Championship' OR TR.OverviewPage LIKE 'Season _ World Championship')" },
  { trophy: 'msi', where: "TR.OverviewPage LIKE '% Mid-Season Invitational'" },
  { trophy: 'first-stand', where: "TR.OverviewPage LIKE '% First Stand'" }
];

// Leaguepedia country names → ISO 3166-1 alpha-2 codes (flags and localized names in the game use the code).
const COUNTRY_CODES = {
  'South Korea': 'kr', 'Korea': 'kr', 'China': 'cn', 'Taiwan': 'tw', 'Hong Kong': 'hk', 'Macau': 'mo', 'Japan': 'jp',
  'Vietnam': 'vn', 'Philippines': 'ph', 'Thailand': 'th', 'Malaysia': 'my', 'Singapore': 'sg', 'Indonesia': 'id',
  'Australia': 'au', 'New Zealand': 'nz', 'United States': 'us', 'Canada': 'ca', 'Mexico': 'mx', 'Brazil': 'br',
  'Argentina': 'ar', 'Chile': 'cl', 'Peru': 'pe', 'Colombia': 'co', 'Uruguay': 'uy', 'Venezuela': 've', 'Paraguay': 'py',
  'Ecuador': 'ec', 'Bolivia': 'bo', 'Costa Rica': 'cr', 'Puerto Rico': 'pr', 'Dominican Republic': 'do',
  'Denmark': 'dk', 'Sweden': 'se', 'Norway': 'no', 'Finland': 'fi', 'Iceland': 'is', 'Germany': 'de', 'France': 'fr',
  'Spain': 'es', 'Portugal': 'pt', 'Italy': 'it', 'Poland': 'pl', 'Czech Republic': 'cz', 'Czechia': 'cz', 'Slovakia': 'sk',
  'Slovenia': 'si', 'Croatia': 'hr', 'Serbia': 'rs', 'Bosnia and Herzegovina': 'ba', 'Montenegro': 'me', 'North Macedonia': 'mk',
  'Bulgaria': 'bg', 'Romania': 'ro', 'Hungary': 'hu', 'Greece': 'gr', 'Cyprus': 'cy', 'Turkey': 'tr', 'Türkiye': 'tr',
  'United Kingdom': 'gb', 'England': 'gb', 'Scotland': 'gb', 'Wales': 'gb', 'Northern Ireland': 'gb', 'Ireland': 'ie',
  'Netherlands': 'nl', 'Belgium': 'be', 'Luxembourg': 'lu', 'Switzerland': 'ch', 'Austria': 'at', 'Lithuania': 'lt',
  'Latvia': 'lv', 'Estonia': 'ee', 'Ukraine': 'ua', 'Belarus': 'by', 'Russia': 'ru', 'Armenia': 'am', 'Georgia': 'ge',
  'Israel': 'il', 'Egypt': 'eg', 'Morocco': 'ma', 'Tunisia': 'tn', 'Algeria': 'dz', 'South Africa': 'za', 'Iran': 'ir',
  'India': 'in', 'Pakistan': 'pk', 'Kazakhstan': 'kz', 'Mongolia': 'mn', 'Saudi Arabia': 'sa', 'Lebanon': 'lb', 'Albania': 'al', 'Jordan': 'jo', 'Afghanistan': 'af', 'Guatemala': 'gt', 'El Salvador': 'sv', 'Republic of Ireland': 'ie'
};
const isCoachRole = role => /coach/i.test(role || '');
// Positions as Leaguepedia writes them on rosters; a multi-role entry ("Mid,Bot") counts its first one (as in Guess the Pro).
const POSITIONS = { top: 'top', jungle: 'jungle', mid: 'mid', bot: 'bot', 'ad carry': 'bot', adc: 'bot', support: 'support' };
const positionOf = role => POSITIONS[(role || '').split(',')[0].trim().toLowerCase()] || null;
// A position counts as an answer for the Grid's role condition from this many tournaments on (the main one always).
const MIN_ROLE_TOURNAMENTS = 2;
// "Retired" in the grid means retired as a player: fully retired on Leaguepedia, or now in a non-playing
// role (coach, analyst, caster…) — Leaguepedia's IsRetired stays 0 for players who became coaches.
const isRetiredPlayer = prof => prof?.IsRetired === '1'
  || Boolean(prof?.Role && !/^(top|jungle|mid|bot|ad carry|support)$/i.test(prof.Role.trim()));
// Leaguepedia often never marks free agents as retired: a player whose last official roster started this long ago
// counts as retired too.
// Only official play counts: tier-1 leagues, international events and the regional tier-2 leagues (ACADEMY_LEAGUES) —
// never showmatches, legend or streamer cups (PraY, last in the LCK in 2019, played a streamer league in 2025).
// 12 months: a player who sat out a whole season (BeryL in 2026) is retired; a free agent between seasons is not.
const INACTIVE_MONTHS = 12;
// Official play outside our five leagues also keeps a player active: the other tier-1 regions (LCP took in the VCS and
// LJL in 2025) and official cups.
const OTHER_OFFICIAL = ['League of Legends Championship Pacific', 'Circuit Brazilian League of Legends', 'Esports World Cup',
  'KeSPA Cup', 'Demacia Cup'];
const nickFromPage = page => page.replace(/\s*\(.*\)\s*$/, '');
// MediaWiki titles always start upper-case ("kkOma" is stored as page "KkOma"), and "_" is a space
// ("Hope (Wang_Jie)" is "Hope (Wang Jie)" — without this one person got two records).
const pageKey = link => { const l = link.replace(/_/g, ' '); return l.charAt(0).toUpperCase() + l.slice(1); };
const ENTITIES = { nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', '#39': "'" };
const decodeEntities = s => (s || '').replace(/&(nbsp|amp|quot|apos|lt|gt|#39);/g, (_, e) => ENTITIES[e]).replace(/\s+/g, ' ').trim();

async function loadTeamOverrides() {
  const raw = JSON.parse(await readFile(path.join(DATA_DIR, 'team-overrides.json'), 'utf8'));
  const mergeInto = new Map();
  for (const [org, names] of Object.entries(raw.merge || {})) names.forEach(n => mergeInto.set(n, org));
  return { mergeInto, split: new Set(raw.split || []), raw };
}
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
const step = msg => console.log(`\n▶ ${msg}`);

async function main() {
  const user = await login();
  console.log(user ? `Zalogowano jako ${user}` : 'Tryb anonimowy');

  step('Składy turniejowe (TournamentPlayers × Tournaments)');
  const leagueNames = [...LEAGUE_OF.keys(), ...INTERNATIONAL];
  const rosterRows = await cargoQuery({
    tables: 'TournamentPlayers=TP,Tournaments=T',
    joinOn: 'TP.OverviewPage=T.OverviewPage',
    fields: 'TP.Team=Team,TP.Link=Link,TP.Role=Role,TP.OverviewPage=Page,T.League=League',
    where: `T.League IN (${leagueNames.map(cargoStr).join(',')}) AND T.TournamentLevel='Primary' AND TP.Link IS NOT NULL AND TP.Team IS NOT NULL`,
    orderBy: 'TP.OverviewPage,TP.Team',
    fresh
  });
  console.log(`  ${rosterRows.length} wierszy`);

  step('Składy akademii (najwyższa liga zaplecza w regionie)');
  const academyRows = await cargoQuery({
    tables: 'TournamentPlayers=TP,Tournaments=T',
    joinOn: 'TP.OverviewPage=T.OverviewPage',
    fields: 'TP.Team=Team,TP.Link=Link,TP.Role=Role',
    where: `T.League IN (${ACADEMY_LEAGUES.map(cargoStr).join(',')}) AND (T.TournamentLevel IS NULL OR T.TournamentLevel NOT IN ('Showmatch','Qualifier'))`
      + ' AND TP.Link IS NOT NULL AND TP.Team IS NOT NULL',
    groupBy: 'TP.Team,TP.Link,TP.Role',
    fresh
  });
  console.log(`  ${academyRows.length} wierszy`);

  step('Zwycięzcy Worlds / MSI / First Stand');
  const winners = []; // { trophy, page, team }
  for (const ev of TROPHY_EVENTS) {
    const rows = await cargoQuery({
      tables: 'TournamentResults=TR',
      fields: 'TR.OverviewPage=Page,TR.Team=Team',
      where: `${ev.where} AND TR.Place_Number=1 AND TR.Team IS NOT NULL AND TR.Team != ''`,
      fresh
    });
    rows.forEach(r => winners.push({ trophy: ev.trophy, page: r.Page, team: r.Team }));
    console.log(`  ${ev.trophy}: ${rows.map(r => `${r.Page.match(/\d{4}|Season \d/)?.[0]} ${r.Team}`).join(', ')}`);
  }

  step('Drużyny i zmiany nazw (Teams)');
  const teamNames = [...new Set(rosterRows.map(r => r.Team))];
  const teamRows = [];
  for (const names of chunk(teamNames, 100)) {
    teamRows.push(...await cargoQuery({
      tables: 'Teams',
      fields: 'Name,Short,Image,RenamedTo',
      where: `Name IN (${names.map(cargoStr).join(',')})`,
      fresh
    }));
  }
  const teamInfo = new Map(teamRows.map(t => [t.Name, t]));
  const overrides = await loadTeamOverrides();
  // Rename targets and override organizations may be outside the roster data — fetch them too (for logos).
  const missingTargets = [...new Set([...teamRows.map(t => t.RenamedTo), ...Object.keys(overrides.raw.merge || {})]
    .filter(n => n && !teamInfo.has(n)))];
  for (const names of chunk(missingTargets, 100)) {
    (await cargoQuery({ tables: 'Teams', fields: 'Name,Short,Image,RenamedTo', where: `Name IN (${names.map(cargoStr).join(',')})`, fresh }))
      .forEach(t => teamInfo.set(t.Name, t));
  }
  /** Team name → organization: override merges win, otherwise follow Leaguepedia renames unless split. */
  const franchiseOf = name => {
    const seen = new Set();
    while (!seen.has(name)) {
      seen.add(name);
      if (overrides.mergeInto.has(name)) return overrides.mergeInto.get(name);
      const next = teamInfo.get(name)?.RenamedTo;
      if (!next || overrides.split.has(name)) return name;
      name = next;
    }
    return name;
  };
  const northTeams = new Set(rosterRows.filter(r => r.League === LTA_NORTH).map(r => franchiseOf(r.Team)));
  const leagueOf = r => (r.League === LTA_COMBINED && northTeams.has(franchiseOf(r.Team)) ? 'LCS' : LEAGUE_OF.get(r.League));
  const known = new Set([...teamInfo.keys(), ...teamNames]);
  const unknown = [...overrides.mergeInto.keys(), ...overrides.split].filter(n => !known.has(n));
  if (unknown.length) console.warn(`  ⚠ team-overrides.json: brak w danych (literówka albo drużyna bez meczów w ligach): ${unknown.join(', ')}`);

  step('Profile graczy (Players)');
  const links = [...new Set(rosterRows.map(r => r.Link))];
  const byPage = new Map(); // canonical OverviewPage → profile
  // Cargo compares strings case-insensitively and returns the canonical spelling: a roster link "IgNar"
  // comes back as page "Ignar". Without a case-insensitive fallback such players were split in two.
  const byPageLower = new Map();
  const addProfile = p => { byPage.set(p.OverviewPage, p); byPageLower.set(p.OverviewPage.toLowerCase(), p); };
  const findProfile = page => byPage.get(page) || byPageLower.get(page?.toLowerCase());
  const profileQuery = (where, i, n) => {
    process.stdout.write(`  partia ${i + 1}/${n}\r`);
    return cargoQuery({ tables: 'Players', fields: 'ID,OverviewPage,Name,IsRetired,Role,Country,NationalityPrimary,Nationality,Team', where, fresh });
  };
  const keys = [...new Set(links.map(pageKey))];
  for (const [i, batch] of chunk(keys, 150).entries()) {
    (await profileQuery(`OverviewPage IN (${batch.map(cargoStr).join(',')})`, i, Math.ceil(keys.length / 150)))
      .forEach(addProfile);
  }
  // Links that are redirects (renamed players, alternate spellings) resolve through PlayerRedirects.
  const unresolved = keys.filter(k => !findProfile(k));
  const redirectTo = new Map();
  for (const batch of chunk(unresolved, 150)) {
    (await cargoQuery({ tables: 'PlayerRedirects', fields: 'AllName,OverviewPage', where: `AllName IN (${batch.map(cargoStr).join(',')})`, fresh }))
      .forEach(r => redirectTo.set(r.AllName.toLowerCase(), r.OverviewPage));
  }
  const targets = [...new Set(redirectTo.values())].filter(p => !findProfile(p));
  for (const [i, batch] of chunk(targets, 150).entries()) {
    (await profileQuery(`OverviewPage IN (${batch.map(cargoStr).join(',')})`, i, Math.ceil(targets.length / 150)))
      .forEach(addProfile);
  }
  /** Roster link → its profile (direct page, or via redirect). */
  const profiles = new Map();
  for (const link of links) {
    const k = pageKey(link);
    const prof = findProfile(k) || findProfile(redirectTo.get(k.toLowerCase()));
    if (prof) profiles.set(link, prof);
  }
  console.log(`  ${profiles.size}/${links.length} profili`);

  step(`Ostatni występ jako gracz (nieaktywni od ${INACTIVE_MONTHS} mies. = emeryci)`);
  const lastPlayedOf = new Map(); // canonical page → latest official tournament start as a player (see INACTIVE_MONTHS)
  const competitive = [...LEAGUE_OF.keys(), ...INTERNATIONAL, ...ACADEMY_LEAGUES, ...OTHER_OFFICIAL].map(cargoStr).join(',');
  for (const [i, batch] of chunk(links, 150).entries()) {
    process.stdout.write(`  partia ${i + 1}/${Math.ceil(links.length / 150)}\r`);
    const rows = await cargoQuery({
      tables: 'TournamentPlayers=TP,Tournaments=T',
      joinOn: 'TP.OverviewPage=T.OverviewPage',
      fields: 'TP.Link=Link,MAX(T.DateStart)=Last',
      where: `TP.Link IN (${batch.map(cargoStr).join(',')}) AND (TP.Role IS NULL OR TP.Role NOT LIKE '%oach%')`
        + ` AND T.League IN (${competitive}) AND (T.TournamentLevel IS NULL OR T.TournamentLevel != 'Showmatch')`,
      groupBy: 'TP.Link',
      fresh
    });
    for (const r of rows) {
      const page = profiles.get(r.Link)?.OverviewPage || pageKey(r.Link);
      if (r.Last && r.Last > (lastPlayedOf.get(page) || '')) lastPlayedOf.set(page, r.Last);
    }
  }
  const inactiveSince = new Date();
  inactiveSince.setUTCMonth(inactiveSince.getUTCMonth() - INACTIVE_MONTHS);
  const cutoff = inactiveSince.toISOString().slice(0, 10);
  console.log(`  ${lastPlayedOf.size} graczy z datą ostatniego turnieju; granica: ${cutoff}`);

  step('Składanie bazy');
  const unknownCountries = new Map();
  const nationalityOf = prof => {
    const country = decodeEntities(prof?.NationalityPrimary || prof?.Country);
    if (country && !COUNTRY_CODES[country]) unknownCountries.set(country, (unknownCountries.get(country) || 0) + 1);
    return COUNTRY_CODES[country] || '';
  };
  // Every nationality, the primary one first — only kept when there is more than one (Bwipo: Belgium, Brazil).
  const nationalitiesOf = (prof, primary) => {
    const all = decodeEntities(prof?.Nationality).split(',').map(s => COUNTRY_CODES[s.trim()]).filter(Boolean);
    const list = [...new Set([primary, ...all].filter(Boolean))];
    return list.length > 1 ? list : undefined;
  };
  const players = new Map(); // wikiPage → Player
  const teamUsage = new Map(); // franchise → number of player/coach tournaments
  const rosters = new Map(); // "page|team" → Set<wikiPage> (players and coaches — used for trophies)
  const squads = new Map(); // "page|team" → Set<wikiPage> (players and coaches — used for teammates)
  const rosterPlayers = new Map(); // "page|team" → Set<wikiPage> who were on it as players (not coaches)
  const teamLeagues = new Map(); // franchise → Map<league, tournaments> (its home league is the top one)
  const played = new Set(); // wikiPages with at least one tournament as a player
  const addTo = (map, key, link) => { if (!map.has(key)) map.set(key, new Set()); map.get(key).add(link); };

  // One person may appear under several links (old nick, redirect) — key everything by the canonical page.
  const canonical = link => profiles.get(link)?.OverviewPage || pageKey(link);
  for (const row of rosterRows) {
    const r = { ...row, Link: canonical(row.Link) };
    const key = r.Page + '|' + r.Team;
    // Being on a roster as a player or as a coach counts the same: team, league, trophy, and everyone else on
    // that roster (e.g. "Odoamne × coach" accepts the coaches who coached Odoamne, BigWei counts for AL and LPL).
    const asCoach = isCoachRole(r.Role);
    if (!asCoach && (!r.Role || /analyst|manager|owner|staff/i.test(r.Role))) continue;
    let p = players.get(r.Link);
    if (!p) {
      const prof = profiles.get(row.Link);
      p = {
        id: slugify(r.Link), nick: decodeEntities(prof?.ID) || nickFromPage(r.Link), name: decodeEntities(prof?.Name), wikiPage: r.Link,
        prof, coach: isCoachRole(prof?.Role), nationality: nationalityOf(prof),
        nationalities: nationalitiesOf(prof, nationalityOf(prof)),
        teams: new Set(), leagues: new Set(), trophies: new Set(), teammates: new Set(), pages: new Set(),
        // The same, but only what was reached as a player: the generator counts a cell's minimum from these.
        playedTeams: new Set(), playedLeagues: new Set(), playedTrophies: new Set(), playedWith: new Set(),
        positions: new Map() // position → tournaments played there
      };
      players.set(r.Link, p);
    }
    if (asCoach) p.coach = true;
    else played.add(r.Link);
    const franchise = franchiseOf(r.Team);
    p.teams.add(franchise);
    if (leagueOf(r)) p.leagues.add(leagueOf(r));
    if (!asCoach) {
      const pos = positionOf(r.Role);
      if (pos) p.positions.set(pos, (p.positions.get(pos) || 0) + 1);
      p.playedTeams.add(franchise);
      if (leagueOf(r)) p.playedLeagues.add(leagueOf(r));
      addTo(rosterPlayers, key, r.Link);
    }
    p.pages.add(r.Page);
    teamUsage.set(franchise, (teamUsage.get(franchise) || 0) + 1);
    if (leagueOf(r)) {
      if (!teamLeagues.has(franchise)) teamLeagues.set(franchise, new Map());
      teamLeagues.get(franchise).set(leagueOf(r), (teamLeagues.get(franchise).get(leagueOf(r)) || 0) + 1);
    }
    addTo(rosters, key, r.Link);
    addTo(squads, key, r.Link);
  }
  // Academy rosters → the organization's team (answers only). The organization is the team itself when it plays
  // under the same name (Karmine Corp in LFL), otherwise the longest known team name it starts with plus a short
  // suffix ("T1 Esports Academy" → T1, "Karmine Corp Blue" → Karmine Corp). Only people already in the database.
  const orgNames = [...new Set([...teamInfo.keys(), ...teamNames])].filter(n => teamUsage.has(franchiseOf(n)))
    .sort((a, b) => b.length - a.length);
  const academyOrg = team => {
    const parent = orgNames.find(n => team.startsWith(n) && ACADEMY_SUFFIX.test(team.slice(n.length)));
    if (parent) return franchiseOf(parent);
    return teamUsage.has(franchiseOf(team)) ? franchiseOf(team) : null;
  };
  const playerByLower = new Map([...players.values()].map(p => [p.wikiPage.toLowerCase(), p]));
  let academyLinks = 0;
  for (const r of academyRows) {
    if (!isCoachRole(r.Role) && (!r.Role || /analyst|manager|owner|staff/i.test(r.Role))) continue;
    const p = players.get(canonical(r.Link)) || playerByLower.get(pageKey(r.Link).toLowerCase())
      || playerByLower.get((redirectTo.get(pageKey(r.Link).toLowerCase()) || '').toLowerCase());
    const org = p && academyOrg(r.Team);
    if (!org || p.teams.has(org)) continue;
    (p.academyTeams ||= new Set()).add(org);
    academyLinks++;
  }
  console.log(`  dodatkowych przypisań gracz → organizacja: ${academyLinks}`);

  // "Retired" means retired as a player, so it never applies to people who only coached (e.g. BigWei).
  let inactiveRetired = 0;
  for (const p of players.values()) {
    p.coachOnly = !played.has(p.wikiPage);
    // No date (the query missed the player) proves nothing, so only a known old date counts.
    const last = lastPlayedOf.get(p.wikiPage);
    // A player on a roster (the profile's current team: Larssen on NAVI's bench, a team in a league we don't track) is not.
    const inactive = Boolean(last) && last < cutoff && !p.prof?.Team?.trim();
    p.retired = !p.coachOnly && (isRetiredPlayer(p.prof) || inactive);
    if (p.retired && !isRetiredPlayer(p.prof)) inactiveRetired++;
  }
  console.log(`  emeryci z powodu nieaktywności (bez statusu na Leaguepedii): ${inactiveRetired}`);

  // Everyone in the database (players and coaches) who shared a roster is "on a team with" each other.
  for (const [key, members] of squads) {
    const asPlayers = rosterPlayers.get(key) || new Set();
    for (const a of members) {
      if (!players.has(a)) continue;
      for (const b of members) {
        if (a === b || !players.has(b)) continue;
        players.get(a).teammates.add(b);
        if (asPlayers.has(a) && asPlayers.has(b)) players.get(a).playedWith.add(b);
      }
    }
  }

  // A winning roster is the team's roster on the event page or any of its sub-pages (Main Event, Play-In…).
  for (const w of winners) {
    for (const [key, members] of rosters) {
      const [page, team] = key.split('|');
      // Compare organizations: results may name "SK Telecom T1" while the roster says "SK Telecom T1 K".
      if (franchiseOf(team) === franchiseOf(w.team) && (page === w.page || page.startsWith(w.page + '/'))) {
        members.forEach(link => players.get(link).trophies.add(w.trophy));
        (rosterPlayers.get(key) || []).forEach(link => players.get(link).playedTrophies.add(w.trophy));
      }
    }
  }

  // Only keep people from the five major leagues (international-only players are noise for the grid).
  const kept = [...players.values()].filter(p => p.leagues.size > 0);
  const keptPages = new Set(kept.map(p => p.wikiPage));

  // Ids must be unique; disambiguated pages ("Clear (Song Hyeon-min)") already slugify differently.
  const idOf = new Map();
  const usedIds = new Set();
  for (const p of kept) {
    let id = p.id;
    for (let n = 2; usedIds.has(id); n++) id = `${p.id}-${n}`;
    usedIds.add(id);
    idOf.set(p.wikiPage, id);
  }
  const teamId = name => slugify(name);
  /** Main position (most tournaments as a player) and every position played often enough to count as an answer. */
  const rolesOf = p => {
    const byCount = [...p.positions].sort((a, b) => b[1] - a[1]);
    if (!byCount.length) return {};
    return { role: byCount[0][0], roles: byCount.filter(([, n], i) => i === 0 || n >= MIN_ROLE_TOURNAMENTS).map(([r]) => r).sort() };
  };
  /** What `p` reached only as a coach (accepted as an answer, but not counted when the generator picks cells). */
  const coachingOnly = p => {
    const only = (all, asPlayer) => [...all].filter(x => !asPlayer.has(x));
    const via = {
      teams: only(p.teams, p.playedTeams).map(teamId).sort(),
      leagues: only(p.leagues, p.playedLeagues).sort(),
      trophies: only(p.trophies, p.playedTrophies).sort(),
      teammates: only(p.teammates, p.playedWith).filter(t => keptPages.has(t)).map(t => idOf.get(t)).sort()
    };
    const kept = Object.fromEntries(Object.entries(via).filter(([, v]) => v.length));
    return Object.keys(kept).length ? { viaCoaching: kept } : {};
  };

  // Same person under two links that Leaguepedia didn't resolve (data/player-merge.json), and a real name from
  // the page's disambiguation when the profile has none — scripts/lib/player-merge.js.
  const mergeMap = await readMergeMap(ROOT);
  const built = kept
    .map(p => ({
      id: idOf.get(p.wikiPage), nick: p.nick, name: p.name, wikiPage: p.wikiPage,
      retired: p.retired, coach: p.coach, ...(p.coachOnly ? { coachOnly: true } : {}), nationality: p.nationality,
      ...(p.nationalities ? { nationalities: p.nationalities } : {}),
      ...rolesOf(p),
      teams: [...p.teams].map(teamId).sort(),
      ...(p.academyTeams ? { academyTeams: [...p.academyTeams].map(teamId).sort() } : {}),
      ...coachingOnly(p),
      leagues: [...p.leagues].sort(),
      trophies: [...p.trophies].sort(),
      teammates: [...p.teammates].filter(t => keptPages.has(t)).map(t => idOf.get(t)).sort(),
      tournaments: p.pages.size
    }))
    .sort((a, b) => a.nick.localeCompare(b.nick, 'en', { sensitivity: 'base' }) || a.id.localeCompare(b.id));
  const { players: out, merged } = mergePlayers(built, mergeMap);
  if (merged.length) console.log(`  scalone duplikaty: ${merged.map(([d, k]) => `${d}→${k}`).join(', ')}`);

  // Announced transfers (data/pending-transfers.json, scripts/lib/transfers.js): the new organization counts in the
  // Grid before the player's first game for it.
  const lpTeamById = new Map(kept.map(p => [idOf.get(p.wikiPage), p.prof?.Team?.trim() || '']));
  const sameFranchise = (a, b) => (a || '') === (b || '') || (Boolean(a) && Boolean(b) && franchiseOf(a) === franchiseOf(b));
  const { live: moves } = liveTransfers((await readTransfers()).transfers, { lpTeamOf: id => lpTeamById.get(id), sameOrg: sameFranchise });
  const byId = new Map(out.map(p => [p.id, p]));
  let movedIn = 0, added = 0;
  for (const tr of moves) {
    const franchise = tr.team && franchiseOf(tr.team);
    if (!franchise || !teamUsage.has(franchise)) continue;
    const league = [...(teamLeagues.get(franchise) || [])].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    let p = byId.get(tr.player);
    if (p && tr.new && p.wikiPage.toLowerCase() !== tr.new.page.toLowerCase()) continue;   // the id is someone else's
    // A newcomer (entry.new) joins the database once he signed for a major-league team: until his first games the
    // rosters don't list him. Once they do, the roster-built entry is used and entry.new is ignored.
    if (!p && tr.new && MAJOR_LEAGUES.includes(league) && !out.some(x => x.wikiPage.toLowerCase() === tr.new.page.toLowerCase())) {
      p = newPlayerOf(tr);
      out.push(p);
      byId.set(p.id, p);
      added++;
    }
    if (p && applyToPlayer(p, tr, { id: teamId(franchise), league })) movedIn++;
  }
  if (added) out.sort((a, b) => a.nick.localeCompare(b.nick, 'en', { sensitivity: 'base' }) || a.id.localeCompare(b.id));
  console.log(`  transfery z pending-transfers.json: ${moves.length}, zmienionych graczy: ${movedIn}, nowych: ${added}`);

  const franchises = new Map();
  for (const name of teamUsage.keys()) {
    // No logo → the game shows a text emblem; borrowing an old name's logo (e.g. Rebels Anarchy for DN Freecs) misleads.
    const info = teamInfo.get(name);
    const label = overrides.raw.labels?.[name] || name;
    const logo = overrides.raw.logos?.[name] || info?.Image || '';
    const league = [...(teamLeagues.get(name) || [])].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    franchises.set(name, { id: teamId(name), name: label, page: name, short: overrides.raw.labels?.[name] ? label : info?.Short || label, logo, league, aliases: [], players: 0 });
  }
  for (const name of new Set([...teamInfo.keys(), ...teamNames])) {
    const org = franchiseOf(name);
    const f = franchises.get(org);
    // The organization's own page title counts as a former name when it is displayed under a newer label.
    if (f && name !== f.name && (name !== org || f.name !== org)) f.aliases.push(name);
  }
  out.forEach(p => p.teams.forEach(t => { const f = [...franchises.values()].find(x => x.id === t); if (f) f.players++; }));
  const teams = [...franchises.values()].filter(t => t.players > 0).sort((a, b) => b.players - a.players);

  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(path.join(DATA_DIR, 'players.json'), JSON.stringify(out) + '\n');
  await writeFile(path.join(DATA_DIR, 'players-index.json'), JSON.stringify(out.map(({ id, nick, name, tournaments }) => ({ id, nick, name, t: tournaments }))) + '\n');
  await writeFile(path.join(DATA_DIR, 'teams.json'), JSON.stringify(teams, null, 1) + '\n');
  // Career Path: every player's team path, in its own file (data/careers.json).
  await buildCareers({ fresh });

  step('Podsumowanie');
  console.log(`  graczy: ${out.length} (emeryci: ${out.filter(p => p.retired).length}, trenerzy: ${out.filter(p => p.coach).length}, w tym tylko trenerzy: ${out.filter(p => p.coachOnly).length})`);
  console.log(`  ligi: ${Object.keys(LEAGUES).map(l => `${l} ${out.filter(p => p.leagues.includes(l)).length}`).join(', ')}`);
  console.log(`  trofea: ${['worlds', 'msi', 'first-stand'].map(t => `${t} ${out.filter(p => p.trophies.includes(t)).length}`).join(', ')}`);
  const nat = Object.entries(Object.groupBy(out.filter(p => p.nationality), p => p.nationality))
    .map(([c, ps]) => [c, ps.length]).sort((a, b) => b[1] - a[1]);
  console.log(`  narodowości: ${nat.map(([c, n]) => `${c} ${n}`).join(', ')}; bez narodowości: ${out.filter(p => !p.nationality).length}`);
  if (unknownCountries.size) console.warn(`  ⚠ nieznane kraje (dodaj do COUNTRY_CODES): ${[...unknownCountries].map(([c, n]) => `${c} (${n})`).join(', ')}`);
  console.log(`  drużyn: ${teams.length}; top: ${teams.slice(0, 8).map(t => `${t.short}(${t.players})`).join(' ')}`);
}

main().catch(e => { console.error('✗ ' + e.message); process.exitCode = 1; });
