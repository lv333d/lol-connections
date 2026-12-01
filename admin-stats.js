/* The admin's "Statystyki": turns GET /api/admin/events (api/_lib/core.js adminEvents — summed counters per day and
   per puzzle) into what the page shows: plain sentences, funnels, the puzzles' difficulty and the smaller tables.
   Pure functions, no DOM: loaded by admin.html, checked by scripts/test-events.mjs. Polish only (the admin's language). */
const STATS_SUMMARY = (() => {
  const ORDER = ['guess', 'path', 'grid'];
  const NAME = { guess: 'Guess the Pro', path: 'Ścieżka kariery', grid: 'Grid' };
  const NAME_IN = { guess: 'w Guess the Pro', path: 'w Ścieżce kariery', grid: 'w Gridzie' };   // "in …" (locative)
  const LOW_DATA = 20;      // fewer games than this: percentages shown greyed, "mało danych"
  const LABEL_PP = 15;      // a puzzle this many points below / above the period's average % won: hard / easy
  const TIMES = ['<1m', '1-2m', '2-5m', '5-10m', '10-20m', '20m+'];
  const TIME_TEXT = { '<1m': 'poniżej minuty', '1-2m': '1–2 min', '2-5m': '2–5 min', '5-10m': '5–10 min', '10-20m': '10–20 min', '20m+': 'ponad 20 min' };
  const STEPS = ['weszło', 'zaczęło', 'skończyło', 'wygrało', 'udostępniło'];

  const pct = (a, b) => (b > 0 ? Math.round(a / b * 100) : null);
  /** Sum of the fields whose name starts with prefix; with a map, also each rest of the name → count. */
  function sumOf(ev, prefix) {
    let n = 0;
    const parts = {};
    for (const [k, v] of Object.entries(ev)) {
      if (!k.startsWith(prefix)) continue;
      n += v;
      const rest = k.slice(prefix.length);
      parts[rest] = (parts[rest] || 0) + v;
    }
    return { n, parts };
  }
  /** The bucket holding the middle game. */
  function median(counts, order) {
    const total = order.reduce((a, k) => a + (counts[k] || 0), 0);
    if (!total) return null;
    let seen = 0;
    for (const k of order) { seen += counts[k] || 0; if (seen * 2 >= total) return k; }
    return null;
  }

  function summarize(data) {
    // All days of the period added up.
    const E = {};
    for (const { ev } of data?.days || []) for (const [k, v] of Object.entries(ev || {})) E[k] = (E[k] || 0) + v;
    const from = data?.from || '', to = data?.to || '';

    const funnel = {}, boards = {}, next = {}, returning = {}, archive = {}, guide = {}, times = {};
    let views = 0, newViews = 0, finished = 0, shares = 0;
    for (const m of ORDER) {
      const v = sumOf(E, `${m}.view.`);
      const steps = [
        v.n,
        E[`${m}.start.today`] || 0,
        sumOf(E, `${m}.finish.today.`).n,
        E[`${m}.finish.today.won`] || 0,
        sumOf(E, `${m}.share.`).n
      ];
      // % of the step before; sharing: % of the finished games (losers share too).
      funnel[m] = steps.map((n, i) => ({ step: STEPS[i], n, pct: i === 0 ? (n ? 100 : null) : pct(n, steps[i === 4 ? 2 : i - 1]) }));
      views += v.n; newViews += v.parts.new || 0; finished += steps[2]; shares += steps[4];
      returning[m] = { new: v.parts.new || 0, returning: v.parts.returning || 0, days: sumOf(E, `${m}.days.`).parts };
      times[m] = median(sumOf(E, `${m}.time.`).parts, TIMES);

      const to2 = sumOf(E, `next.${m}.`).parts;
      const moved = Object.values(to2).reduce((a, b) => a + b, 0);
      next[m] = { finished: steps[2], moved, pct: pct(moved, steps[2]), to: Object.fromEntries(ORDER.filter(x => x !== m).map(x => [x, { n: to2[x] || 0, pct: pct(to2[x] || 0, steps[2]) }])) };

      archive[m] = { games: E[`${m}.start.archive`] || 0, age: sumOf(E, `${m}.archive.age.`).parts };
      const g = sumOf(E, `guide.${m}.`).parts;
      guide[m] = { shown: Object.values(g).reduce((a, b) => a + b, 0), done: (g['auto.done'] || 0) + (g['button.done'] || 0), auto: (g['auto.done'] || 0) + (g['auto.skip'] || 0) };

      // Puzzles: % won against the period's average; few games → no label.
      const list = (data?.boards?.[m] || []).filter(b => (b.finish || 0) + (b.start || 0) > 0).map(b => {
        const played = b.finish || 0;
        const scoreSum = Array.from({ length: 10 }, (_, n) => n * (b[`score.${n}`] || 0)).reduce((a, c) => a + c, 0);
        const t = {};
        for (const k of TIMES) t[k] = b[`time.${k}`] || 0;
        return {
          date: b.date, started: b.start || 0, played, winPct: pct(b.won || 0, played),
          avgTries: played ? Math.round((b.tries || 0) / played * 10) / 10 : null,
          avgScore: m === 'grid' && played ? Math.round(scoreSum / played * 10) / 10 : null,
          typicalTime: median(t, TIMES), shares: b.share || 0, lowData: played < LOW_DATA,
          archive: Boolean(from) && b.date < from, label: null
        };
      });
      const solid = list.filter(b => !b.lowData && b.winPct !== null);
      const avg = solid.length ? solid.reduce((a, b) => a + b.winPct, 0) / solid.length : null;
      for (const b of solid) b.label = b.winPct <= avg - LABEL_PP ? 'trudna' : b.winPct >= avg + LABEL_PP ? 'łatwa' : 'normalna';
      boards[m] = { avgWinPct: avg === null ? null : Math.round(avg), list };
    }

    const langs = {};
    for (const [k, v] of Object.entries(E)) { const l = /^\w+\.lang\.(\w+)$/.exec(k)?.[1]; if (l) langs[l] = (langs[l] || 0) + v; }
    const totals = { views, newViews, newPct: pct(newViews, views), finished, shares, sharePct: pct(shares, finished), allDone: E.alldone || 0 };
    const streaks = sumOf(E, 'streak.').parts;
    const langSwitch = sumOf(E, 'langswitch.').parts;

    return { from, to, totals, funnel, boards, next, returning, times, streaks, langs, langSwitch, archive, guide, sentences: sentences({ totals, funnel, boards, next }), LOW_DATA };
  }

  const STEP_TEXT = ['', 'z tych, które weszły, zaczyna grać (robi pierwszy ruch)', 'z tych, które zaczęły, kończy grę'];
  const dateText = d => new Date(d + 'T00:00:00Z').toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  function sentences({ totals, funnel, boards, next }) {
    if (!totals.views && !totals.finished) return ['Brak danych w tym okresie.'];
    const out = [];
    out.push(`W tym okresie było ${totals.views} wejść do gier` + (totals.newPct !== null ? `, z czego ${totals.newPct}% to nowi gracze.` : '.'));
    // The weakest step of any game (enough data only).
    let worst = null;
    for (const m of ORDER) funnel[m].forEach((s, i) => {
      if ((i !== 1 && i !== 2) || s.pct === null || funnel[m][i - 1].n < LOW_DATA) return;   // where people drop out
      if (!worst || s.pct < worst.pct) worst = { m, i, pct: s.pct };
    });
    if (worst) out.push(`Najsłabszy moment: ${NAME_IN[worst.m]} tylko ${worst.pct}% osób ${STEP_TEXT[worst.i]}.`);
    if (totals.sharePct !== null && totals.finished >= LOW_DATA) out.push(`${totals.sharePct} na 100 osób, które skończyły grę, udostępnia wynik.`);
    let hard = null;
    for (const m of ORDER) for (const b of boards[m].list) if (b.label === 'trudna' && (!hard || b.winPct < hard.winPct)) hard = { ...b, m };
    if (hard) out.push(`Najtrudniejsza zagadka: ${NAME[hard.m]} z ${dateText(hard.date)} — wygrało tylko ${hard.winPct}% (średnio ${boards[hard.m].avgWinPct}%).`);
    const fin = ORDER.reduce((a, m) => a + next[m].finished, 0), moved = ORDER.reduce((a, m) => a + next[m].moved, 0);
    if (fin >= LOW_DATA) out.push(`Po skończeniu gry ${pct(moved, fin)}% osób przechodzi z okienka wyniku do kolejnej gry.`);
    return out;
  }

  return { summarize, ORDER, NAME, TIMES, TIME_TEXT, LOW_DATA };
})();
