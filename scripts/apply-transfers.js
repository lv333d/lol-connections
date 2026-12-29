// Applies data/pending-transfers.json to the current database without a Leaguepedia rebuild — for the off-season,
// when Leaguepedia is half-updated and a rebuild would pull in its gaps (scripts/lib/transfers.js, the same rules
// build-player-db.js and build-careers.js apply on a rebuild):
//   data/players.json, players-index.json  the new organization and its major league (LoL Grid); newcomers (entry.new)
//   data/careers.json                      the new organization as the current circle (Career Path)
// Usage: node scripts/apply-transfers.js   then npm run build-guess -- --fresh (Guess the Pro team, league, role).
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ROOT } from './lib/puzzles.js';
import { readMergeMap, playerIndex } from './lib/player-merge.js';
import { readTransfers, liveTransfers, applyToPlayer, applyToCareer, newPlayerOf, MAJOR_LEAGUES } from './lib/transfers.js';

const DATA_DIR = path.join(ROOT, 'data');
const read = async f => JSON.parse(await readFile(path.join(DATA_DIR, f), 'utf8'));
const db = await read('players.json');
const teams = await read('teams.json');
const careers = await read('careers.json');
const overrides = await read('team-overrides.json');

// Team name → organization (teams.json names and former names, team-overrides.json "merge"), as in build-guess-pool.js.
const orgByName = new Map();
for (const t of teams) [t.page, t.name, ...t.aliases].forEach(n => orgByName.set(n.toLowerCase(), t));
for (const [org, names] of Object.entries(overrides.merge || {})) {
  const t = orgByName.get(org.toLowerCase());
  if (t) names.forEach(n => orgByName.set(n.toLowerCase(), t));
}

const { live } = liveTransfers((await readTransfers()).transfers);
const byId = new Map(db.map(p => [p.id, p]));
let moved = 0, added = 0, paths = 0;
const skipped = [];
for (const tr of live) {
  if (!tr.team) continue;   // a free agent keeps his history (Guess the Pro reads the entry itself)
  const org = orgByName.get(tr.team.toLowerCase());
  if (!org) { skipped.push(`${tr.player} → ${tr.team} (drużyny nie ma w teams.json)`); continue; }
  let p = byId.get(tr.player);
  if (p && tr.new && p.wikiPage.toLowerCase() !== tr.new.page.toLowerCase()) { skipped.push(`${tr.player}: id zajęte przez ${p.wikiPage}`); continue; }
  if (!p && tr.new && MAJOR_LEAGUES.includes(org.league) && !db.some(x => x.wikiPage.toLowerCase() === tr.new.page.toLowerCase())) {
    p = newPlayerOf(tr);
    db.push(p);
    byId.set(p.id, p);
    added++;
  }
  if (!p) { skipped.push(`${tr.player} → ${tr.team} (gracza nie ma w bazie)`); continue; }
  if (applyToPlayer(p, tr, org)) moved++;
  if (careers[p.id]) {
    const before = JSON.stringify(careers[p.id]);
    careers[p.id] = applyToCareer(careers[p.id], tr, org);
    if (JSON.stringify(careers[p.id]) !== before) paths++;
  }
}
db.sort((a, b) => a.nick.localeCompare(b.nick, 'en', { sensitivity: 'base' }) || a.id.localeCompare(b.id));
await writeFile(path.join(DATA_DIR, 'players.json'), JSON.stringify(db) + '\n');
await writeFile(path.join(DATA_DIR, 'players-index.json'), JSON.stringify(playerIndex(db, await readMergeMap(ROOT))) + '\n');
await writeFile(path.join(DATA_DIR, 'careers.json'), JSON.stringify(careers) + '\n');
console.log(`transfery: ${live.length}; zmienionych graczy: ${moved}, nowych: ${added}, ścieżek: ${paths}`);
if (skipped.length) console.log(`pominięte:\n  ${skipped.join('\n  ')}`);
