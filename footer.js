/* Footer shared by all games (index.html = Guess the Pro, path.html, grid.html): one line — "Legal notice · language ·
   TikTok / Ko-fi / Discord icons" — under the game and the full legal notice in a modal (the links to the other games are today.js).
   The icon links come from data/site-config.json (set in the admin panel); an empty link is hidden. Each icon's viewBox
   is cut to its drawn shape, so all three come out the same size.
   The Riot Games sentence follows Riot's "Legal Jibber Jabber" policy for fan projects.
   On built pages (site.js SITE.built) it also owns the language picker (#langSelect, in the footer): choosing a
   language opens that language's URL (/, /pl, /es, /fr). */
(() => {
  const TEXT = {
    pl: 'LoL Connect to niekomercyjny projekt fanowski. LoL Connect nie jest wspierany przez Riot Games i nie odzwierciedla poglądów ani opinii Riot Games ani nikogo oficjalnie zaangażowanego w tworzenie lub zarządzanie własnościami Riot Games. Riot Games i wszystkie powiązane własności są znakami towarowymi lub zastrzeżonymi znakami towarowymi Riot Games, Inc. Projekt nie jest powiązany z żadną ligą ani drużyną e-sportową — ich nazwy i loga należą do właścicieli. Dane i zdjęcia graczy: {leaguepedia} (teksty na licencji CC BY-SA); prawa do zdjęć należą do ich autorów. Transfery: {leaguepedia} i {sheep}.',
    en: 'LoL Connect is a non-commercial fan project. LoL Connect isn\'t endorsed by Riot Games and doesn\'t reflect the views or opinions of Riot Games or anyone officially involved in producing or managing Riot Games properties. Riot Games, and all associated properties are trademarks or registered trademarks of Riot Games, Inc. This project is not affiliated with any esports league or team — their names and logos belong to their owners. Player data and photos: {leaguepedia} (text licensed CC BY-SA); photos remain the property of their authors. Transfers: {leaguepedia} and {sheep}.',
    es: 'LoL Connect es un proyecto de fans sin ánimo de lucro. LoL Connect no está respaldado por Riot Games y no refleja los puntos de vista ni las opiniones de Riot Games ni de nadie involucrado oficialmente en la producción o gestión de las propiedades de Riot Games. Riot Games y todas las propiedades asociadas son marcas comerciales o marcas registradas de Riot Games, Inc. Este proyecto no está afiliado a ninguna liga ni equipo de esports; sus nombres y logotipos pertenecen a sus propietarios. Datos y fotos de jugadores: {leaguepedia} (textos con licencia CC BY-SA); las fotos pertenecen a sus autores. Fichajes: {leaguepedia} y {sheep}.',
    fr: 'LoL Connect est un projet de fans non commercial. LoL Connect n\'est pas approuvé par Riot Games et ne reflète pas les opinions de Riot Games ni de quiconque officiellement impliqué dans la production ou la gestion des propriétés de Riot Games. Riot Games et toutes les propriétés associées sont des marques commerciales ou des marques déposées de Riot Games, Inc. Ce projet n\'est affilié à aucune ligue ni équipe d\'esport ; leurs noms et logos appartiennent à leurs propriétaires. Données et photos des joueurs : {leaguepedia} (textes sous licence CC BY-SA) ; les photos restent la propriété de leurs auteurs. Transferts : {leaguepedia} et {sheep}.'
  };
  const UI = {
    pl: { legal: 'Informacje prawne', close: 'Zamknij', kofi: 'Wesprzyj na Ko-fi' },
    en: { legal: 'Legal notice', close: 'Close', kofi: 'Support on Ko-fi' },
    es: { legal: 'Aviso legal', close: 'Cerrar', kofi: 'Apóyanos en Ko-fi' },
    fr: { legal: 'Mentions légales', close: 'Fermer', kofi: 'Soutenir sur Ko-fi' }
  };
  const ICONS = {
    tiktok: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.53.02C13.84 0 15.14.01 16.44 0c.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.150-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"/></svg>',
    kofi: '<svg viewBox="1.4 0 22.6 22.6" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M2.5 8.2c0-.66.54-1.2 1.2-1.2h13.6c.66 0 1.2.54 1.2 1.2V14a7 7 0 0 1-7 7H9.5a7 7 0 0 1-7-7zM10.25 18.6l-.75-.68C6.9 15.6 5.4 14.2 5.4 12.5c0-1.4 1.1-2.5 2.5-2.5.8 0 1.6.38 2.35 1 .75-.62 1.55-1 2.35-1 1.4 0 2.5 1.1 2.5 2.5 0 1.7-1.5 3.1-4.1 5.42z"/><path d="M18.5 9h.8a3.6 3.6 0 0 1 0 7.2h-1.9" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M7.5 1.6c-.8 1 .8 1.8 0 3.2M11.5 1.6c-.8 1 .8 1.8 0 3.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    discord: '<svg viewBox="0.08 0.08 23.83 23.83" fill="currentColor" aria-hidden="true"><path d="M20.32 4.37A19.8 19.8 0 0 0 15.4 2.85a13.7 13.7 0 0 0-.63 1.29 18.4 18.4 0 0 0-5.5 0 12.6 12.6 0 0 0-.64-1.29 19.7 19.7 0 0 0-4.92 1.52C.6 9.05-.24 13.6.18 18.1a19.9 19.9 0 0 0 6.03 3.05c.49-.66.92-1.36 1.29-2.1a12.9 12.9 0 0 1-2.03-.97c.17-.12.34-.25.5-.38a14.2 14.2 0 0 0 12.06 0c.16.13.33.26.5.38-.65.38-1.33.71-2.04.98.37.73.8 1.43 1.29 2.09a19.8 19.8 0 0 0 6.03-3.05c.5-5.18-.84-9.7-3.5-13.73zM8.02 15.33c-1.18 0-2.16-1.08-2.16-2.42s.96-2.42 2.16-2.42c1.21 0 2.18 1.1 2.16 2.42 0 1.34-.96 2.42-2.16 2.42zm7.97 0c-1.18 0-2.15-1.08-2.15-2.42s.95-2.42 2.15-2.42c1.21 0 2.18 1.1 2.16 2.42 0 1.34-.95 2.42-2.16 2.42z"/></svg>'
  };
  const LANGS = Object.keys(TEXT);
  const pick = lang => (LANGS.includes(lang) ? lang : 'en');

  const el = (tag, props = {}) => Object.assign(document.createElement(tag), props);

  // The legal notice: a modal like the game's own (closes with ×, Escape — the games' handler — or a click outside).
  const overlay = el('div', { id: 'legalOverlay', className: 'overlay hidden' });
  const modal = el('div', { className: 'modal legal-modal' });
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'legalTitle');
  const close = el('button', { type: 'button', className: 'modal-close', innerHTML: '&times;' });
  const title = el('h2', { id: 'legalTitle' });
  const body = el('p', { className: 'legal-text' });
  modal.append(close, title, body);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  const hideLegal = () => overlay.classList.add('hidden');
  close.addEventListener('click', hideLegal);
  overlay.addEventListener('click', e => { if (e.target === overlay) hideLegal(); });

  // TikTok / Ko-fi / Discord from the admin panel; only https links are used. They are stored scrambled (base64 of
  // the reversed address, scripts/admin-server.js) and put into the link only when someone points at it, taps it or
  // tabs to it, so bots don't find the Discord invite in the page or in data/site-config.json.
  const links = { tiktok: '', kofi: '', discord: '' };
  const unscramble = v => {
    if (typeof v !== 'string' || !v || /^https:\/\//i.test(v)) return v;
    try { return [...new TextDecoder().decode(Uint8Array.from(atob(v), c => c.charCodeAt(0)))].reverse().join(''); } catch { return ''; }
  };
  const safeUrl = u => (typeof u === 'string' && /^https:\/\/[^\s"<>]+$/i.test(u.trim()) ? u.trim() : '');

  const line = document.getElementById('footerLine');
  const langWrap = document.querySelector('.site-footer .lang-wrap'); // moved into the line, after the legal notice
  function render(lang) {
    lang = pick(lang);
    const ui = UI[lang];
    // {leaguepedia} and {sheep} become links to the data sources.
    const SOURCES = { leaguepedia: ['https://lol.fandom.com/', 'Leaguepedia'], sheep: ['https://www.sheepesports.com/', 'Sheep Esports'] };
    body.replaceChildren(...TEXT[lang].split(/\{(leaguepedia|sheep)\}/).map((part, i) => i % 2
      ? el('a', { href: SOURCES[part][0], target: '_blank', rel: 'noopener', textContent: SOURCES[part][1] })
      : document.createTextNode(part)));
    title.textContent = ui.legal;
    close.setAttribute('aria-label', ui.close);
    if (line) {
      const legalBtn = el('button', { type: 'button', className: 'footer-link', textContent: ui.legal });
      legalBtn.addEventListener('click', () => overlay.classList.remove('hidden'));
      const items = [legalBtn];
      if (langWrap) items.push(langWrap);
      const names = { tiktok: 'TikTok', kofi: ui.kofi, discord: 'Discord' };
      const icons = Object.keys(ICONS).filter(k => links[k]).map(k => {
        const a = el('a', { className: 'footer-icon', href: '#', target: '_blank', rel: 'noopener', title: names[k], innerHTML: ICONS[k] });
        a.setAttribute('aria-label', names[k]);
        const reveal = () => { a.href = links[k]; };
        for (const ev of ['pointerenter', 'pointerdown', 'focus']) a.addEventListener(ev, reveal, { once: true });
        return a;
      });
      if (icons.length) { const group = el('span', { className: 'footer-icons' }); group.append(...icons); items.push(group); }
      line.replaceChildren(...items);
    }
  }

  let currentLang = SITE.lang;
  render(currentLang);
  fetch('data/site-config.json', { cache: 'no-cache' })
    .then(r => (r.ok ? r.json() : null))
    .then(cfg => {
      if (!cfg) return;
      for (const k of Object.keys(links)) links[k] = safeUrl(unscramble(cfg[k]));
      render(currentLang);
    })
    .catch(() => { /* no config: the links stay hidden */ });

  document.getElementById('langSelect')?.addEventListener('change', e => {
    if (!LANGS.includes(e.target.value)) return;
    if (SITE.built) {
      SITE.save(e.target.value);
      if (e.target.value !== SITE.lang) EVENTS.send('lang', { to: e.target.value });
      location.href = SITE.path(e.target.value) + location.search;
    } else {
      currentLang = e.target.value;
      render(currentLang);
    }
  });
})();
