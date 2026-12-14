/* Shared by every page, loaded before the game scripts: language ↔ URL mapping.
   Built pages (scripts/build-site.js marks them <html data-built>) have one language per URL — / is English,
   /pl, /es, /fr the others — and the language picker moves to the other URL. The source pages served by the
   local admin server pick the language from the saved choice or the browser and switch it in place. */
const SITE = (() => {
  // Admin "Zagadki" (local admin server only): ?preview=…&bare=1 shows the puzzle alone — no header, date line,
  // search, buttons or footer (style.css html.bare).
  if (/^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname) && /[?&]preview=/.test(location.search) && /[?&]bare=1/.test(location.search)) {
    document.documentElement.classList.add('bare');
  }
  const LANGS = ['pl', 'en', 'es', 'fr'];
  const ORIGIN = 'https://lolconnect.net';
  const built = document.documentElement.hasAttribute('data-built');
  const browserLang = (navigator.languages?.length ? navigator.languages : [navigator.language || ''])
    .map(l => l.slice(0, 2).toLowerCase()).find(l => LANGS.includes(l)) || 'en';
  let saved = null;
  try { saved = localStorage.getItem('lolc_lang'); } catch { /* storage blocked */ }
  const htmlLang = document.documentElement.lang;
  const lang = built && LANGS.includes(htmlLang) ? htmlLang : (LANGS.includes(saved) ? saved : browserLang);
  /** '' (Guess the Pro), 'path' or 'grid' — from /pl/grid, /grid.html, /index.html… */
  const page = location.pathname.replace(/^\/(pl|es|fr)(?=\/|$)/, '').replace(/\.html$/, '')
    .replace(/^\/+|\/+$/g, '').replace(/^index$/, '');
  const path = (l, p = page) => ((l === 'en' ? '' : '/' + l) + (p ? '/' + p : '')) || '/';
  const save = l => { try { localStorage.setItem('lolc_lang', l); } catch { /* storage blocked */ } };
  // Time-limited badges (the "NEW" ribbon on a game tab): gone from data-until (YYYY-MM-DD, UTC) on.
  const today = new Date().toISOString().slice(0, 10);
  document.querySelectorAll('[data-until]').forEach(e => { if (today >= e.dataset.until) e.remove(); });
  return { LANGS, built, lang, page, path, url: (l, p) => ORIGIN + path(l, p), save };
})();

/* The ‹ date › line keeps its arrows in place: the box between them (.date-box: "#12" + the date, centred) gets
   the width of the longest number plus the longest date the arrows can reach (the page's own days, in its language
   and format), measured with the page's own font. The games call it whenever the date is shown. */
function fitDateNav(labels, count) {
  const date = document.getElementById('dateDisplay'), no = document.getElementById('boardNo');
  const box = date?.closest('.date-box');
  if (!box || !labels.length) return;
  const measure = (el, texts) => {
    const probe = el.cloneNode();
    probe.removeAttribute('id');
    probe.style.cssText = 'position:absolute;visibility:hidden;width:auto;min-width:0;overflow:visible';
    box.parentNode.appendChild(probe);
    let w = 0;
    for (const t of texts) { probe.textContent = t; w = Math.max(w, probe.getBoundingClientRect().width); }
    probe.remove();
    return w;
  };
  const gap = no ? parseFloat(getComputedStyle(no).marginRight) || 0 : 0;
  // At least three digits: a day's number can be past the count of days the arrows reach (admin preview: one day).
  const noW = no ? measure(no, ['#' + '8'.repeat(Math.max(3, String(count || 0).length))]) + gap : 0;
  box.style.width = Math.ceil(measure(date, [...new Set(labels)]) + noW + 1) + 'px';
}
// Web fonts can arrive after the first measurement: measure again once they are in.
document.fonts?.ready.then(() => window.dispatchEvent(new Event('lolc:fonts')));

/* Game events → POST /api/event (api/_lib/core.js postEvent): aggregated counters on lolconnect.net, read in the
   admin's "Statystyki". No identifier of the player is sent. EVENTS.send(e, data) adds the page's language and game
   (mode: guess | path | grid) and goes out with sendBeacon (survives leaving the page; fetch keepalive as fallback).
   Nothing is sent from the unbuilt pages of the local admin server, the admin preview (?preview=), a browser that
   opted out (?notrack=1 → umami.disabled, the same switch as Umami) or an automated browser (webdriver, headless,
   Lighthouse). Errors are ignored: the game never waits for this. Umami itself only counts page views. */
const EVENTS = (() => {
  const off = !SITE.built || new URLSearchParams(location.search).has('preview')
    || navigator.webdriver || /HeadlessChrome|PhantomJS|Lighthouse/.test(navigator.userAgent);
  const mode = SITE.page === 'grid' ? 'grid' : SITE.page === 'path' ? 'path' : 'guess';
  return {
    mode,
    send(e, data = {}) {
      if (off) return;
      try { if (localStorage.getItem('umami.disabled')) return; } catch { /* storage blocked: send */ }
      const body = { e, mode, lang: SITE.lang };
      for (const [k, v] of Object.entries(data)) if (v !== undefined) body[k] = v;
      const json = JSON.stringify(body);
      try {
        if (navigator.sendBeacon?.('api/event', json)) return;
        fetch('api/event', { method: 'POST', body: json, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => {});
      } catch { /* ignore */ }
    }
  };
})();

/* Owner's own traffic: ?notrack=1 on any page sets umami.disabled in localStorage (the Umami script then sends
   nothing from this browser), ?notrack=0 removes it. The parameter is dropped from the address afterwards. */
(() => {
  const params = new URLSearchParams(location.search);
  const v = params.get('notrack');
  if (v !== '1' && v !== '0') return;
  let msg;
  try {
    if (v === '1') localStorage.setItem('umami.disabled', '1'); else localStorage.removeItem('umami.disabled');
    msg = v === '1' ? 'Umami: tracking disabled in this browser' : 'Umami: tracking enabled again';
  } catch { msg = 'Umami: storage blocked, setting not saved'; }
  console.info(msg);
  const toast = document.createElement('div');
  toast.textContent = msg;
  toast.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:9999;padding:8px 14px;'
    + 'border-radius:8px;background:#111;color:#eee;font:14px sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.5)';
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3000);
  params.delete('notrack');
  const q = params.toString();
  history.replaceState(history.state, '', location.pathname + (q ? '?' + q : '') + location.hash);
})();

/* The "view" event (EVENTS): the first view of a game on a UTC day — new or returning, and how many earlier days this
   browser opened that game (a range). No cookies or identifier: localStorage keeps only the visit days per
   game (lolc_visits: { grid: [...], guess: [...], path: [...] }, UTC YYYY-MM-DD — the same day as todayKey() in the games — the
   newest VISIT_DAYS each). Every view of a built game page ('' = guess, 'path', 'grid') adds today to that game; only the
   view that adds it sends "view" { visitor: new (no earlier day in any game) | returning, days: range of this game's
   earlier days }, so reloads and new tabs the same day are not counted again. First run without the per-game lists (nothing stored, or
   the earlier plain list of days): they start from the games' saves before today (grid.js lolg_state_<date>,
   guess.js lolgp_state_<date>, path.js lolpa_state_<date>), so earlier players stay returning (archive boards can overcount that once). Blocked
   storage counts as new. Not sent from the admin preview (?preview=) or from the source pages of the local admin
   server (not built). */
(() => {
  if (!SITE.built || !['', 'path', 'grid'].includes(SITE.page)) return;
  if (new URLSearchParams(location.search).has('preview')) return;
  const VISIT_DAYS = 120;
  const mode = SITE.page === 'grid' ? 'grid' : SITE.page === 'path' ? 'path' : 'guess';
  const GAMES = ['grid', 'guess', 'path'];
  const today = new Date().toISOString().slice(0, 10); // same UTC day as todayKey() in the games
  const isDay = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  const before = { grid: [], guess: [], path: [] };
  let firstToday = true;
  try {
    let visits = null;
    try { visits = JSON.parse(localStorage.getItem('lolc_visits')); } catch { /* unreadable: start over */ }
    if (!visits || typeof visits !== 'object' || Array.isArray(visits)) {
      visits = { grid: [], guess: [], path: [] };
      for (let i = 0; i < localStorage.length; i++) {
        const [, prefix, date] = /^(lolg|lolgp|lolpa)_state_(\d{4}-\d{2}-\d{2})$/.exec(localStorage.key(i)) || [];
        if (date && date < today) visits[{ lolg: 'grid', lolgp: 'guess', lolpa: 'path' }[prefix]].push(date);
      }
    }
    for (const game of GAMES) {
      const days = [...new Set((Array.isArray(visits[game]) ? visits[game] : []).filter(isDay))];
      before[game] = days.filter(d => d < today);
      if (game === mode) { firstToday = !days.includes(today); if (firstToday) days.push(today); }
      visits[game] = days.sort().slice(-VISIT_DAYS);
    }
    localStorage.setItem('lolc_visits', JSON.stringify({ grid: visits.grid, guess: visits.guess, path: visits.path }));
  } catch { /* storage blocked: counts as new */ }
  if (!firstToday) return;
  // Ranges, not exact counts, so the values stay few and can't single anyone out.
  const RANGES = [[0, '0'], [1, '1'], [3, '2-3'], [7, '4-7'], [14, '8-14'], [30, '15-30'], [60, '31-60'], [90, '61-90']];
  const range = n => RANGES.find(([max]) => n <= max)?.[1] || '90+';
  EVENTS.send('view', { visitor: GAMES.some(g => before[g].length) ? 'returning' : 'new', days: range(before[mode].length) });
})();

/* Notice under every game (the first line of the footer), in the page's language. Temporary: remove the text
   below (NOTICE = null) once the off-season rosters have settled. */
(() => {
  const NOTICE = {
    pl: 'W trakcie offseasonu dane o drużynach mogą być niekompletne (szczególnie w Chinach).',
    en: 'During the off-season, team data may be incomplete (especially in China).',
    es: 'Durante la pretemporada, los datos de los equipos pueden estar incompletos (sobre todo en China).',
    fr: 'Pendant l’intersaison, les données des équipes peuvent être incomplètes (surtout en Chine).'
  };
  const footer = document.querySelector('.site-footer');
  if (!NOTICE || !footer) return;
  const box = document.createElement('p');
  box.className = 'site-notice';
  box.setAttribute('role', 'note');
  box.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v6"/><circle cx="12" cy="7.5" r=".6" fill="currentColor"/></svg><span></span>';
  box.lastChild.textContent = NOTICE[SITE.lang] || NOTICE.en;
  footer.prepend(box);
})();

/* Tooltip bubble, shared by the games: the "i" on Grid's condition cards, Guess the Pro's tiles, Career Path's circles.
   One bubble (#condTip, role="tooltip") at a time, placed next to the button that opened it: above it, or below
   when there is no room above, and moved sideways to stay on screen (the arrow keeps pointing at the button).
   Mouse: shows on hover, a click pins it. Touch: a tap opens / closes it. Keyboard: Enter or Space on the button.
   Closes on a click outside, Esc (before anything else Esc does), opening another one, scrolling or resizing.
   While open, the button points at it with aria-describedby. */
let tipFor = null, tipPinned = false, tipHideTimer = 0;
const tipBox = (() => {
  const box = document.createElement('div');
  box.className = 'cond-tip hidden';
  box.id = 'condTip';
  box.setAttribute('role', 'tooltip');
  box.appendChild(document.createElement('span')).className = 'cond-tip-text';
  document.body.appendChild(box);
  box.addEventListener('pointerenter', () => clearTimeout(tipHideTimer));
  box.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && !tipPinned) scheduleCloseTip(); });
  return box;
})();

function openTip(anchor, text, pinned) {
  clearTimeout(tipHideTimer);
  if (tipFor && tipFor !== anchor) closeTip();
  tipFor = anchor;
  tipPinned = pinned;
  tipBox.firstChild.textContent = text;
  tipBox.classList.remove('hidden', 'below');
  anchor.setAttribute('aria-describedby', 'condTip');
  anchor.classList.add('tip-open');
  placeTip();
}

function placeTip() {
  if (!tipFor) return;
  const r = tipFor.getBoundingClientRect();
  const w = tipBox.offsetWidth, h = tipBox.offsetHeight, gap = 10, edge = 8;
  const below = r.top - gap - h < edge;
  const cx = r.left + r.width / 2;
  const left = Math.max(edge, Math.min(cx - w / 2, window.innerWidth - w - edge));
  const top = below ? Math.min(r.bottom + gap, window.innerHeight - h - edge) : r.top - gap - h;
  tipBox.classList.toggle('below', below);
  tipBox.style.left = left + 'px';
  tipBox.style.top = Math.max(edge, top) + 'px';
  tipBox.style.setProperty('--arrow-x', Math.max(12, Math.min(w - 12, cx - left)) + 'px');
}

function closeTip() {
  clearTimeout(tipHideTimer);
  if (!tipFor) return;
  tipFor.removeAttribute('aria-describedby');
  tipFor.classList.remove('tip-open');
  tipFor = null;
  tipPinned = false;
  tipBox.classList.add('hidden');
}
const scheduleCloseTip = () => { clearTimeout(tipHideTimer); tipHideTimer = setTimeout(closeTip, 150); };
function toggleTip(anchor, text) {
  if (tipFor === anchor && tipPinned) closeTip(); else openTip(anchor, text, true);
}
function bindTip(btn, text) {
  btn.addEventListener('click', e => { e.stopPropagation(); toggleTip(btn, text); });
  // Hover only for a real mouse: on touch the tap (click) does it, or the bubble would open and close at once.
  btn.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse' && !(tipFor === btn && tipPinned)) openTip(btn, text, false); });
  btn.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && tipFor === btn && !tipPinned) scheduleCloseTip(); });
  btn.addEventListener('blur', () => { if (tipFor === btn && !btn.matches(':hover')) closeTip(); });
}
document.addEventListener('click', e => { if (tipFor && !tipFor.contains(e.target) && !tipBox.contains(e.target) && !e.target.closest('.cond')) closeTip(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && tipFor) { const a = tipFor; closeTip(); a.focus?.(); e.stopImmediatePropagation(); }
}, true);
window.addEventListener('scroll', closeTip, { passive: true });
window.addEventListener('resize', closeTip);
