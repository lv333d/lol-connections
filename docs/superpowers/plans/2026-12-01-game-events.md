# Zdarzenia gier + nowy panel admina — plan wdrożenia

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Zdarzenia z gier zapisywane jako zagregowane liczniki we własnym backendzie (Vercel + Upstash) i pokazane w przebudowanym, czytelnym panelu admina; Umami tylko do odsłon.

**Architecture:** Gra wysyła `POST /api/event` (sendBeacon). `api/_lib/core.js` waliduje i zamienia zdarzenie na listę pól liczników, zapisywanych jedną operacją `store.bump(key, fields, ttl)` (Redis: Lua EVAL; pamięć: JS). Admin czyta `GET /api/admin/events?from&to` (Redis pipeline) i składa z tego zdania, lejki i tabele.

**Tech Stack:** vanilla JS (przeglądarka), Node ≥ 20 ESM, Vercel Functions, Upstash Redis REST, `node:assert` w `scripts/test-*.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-01-game-events-design.md`

## Global Constraints

- Kolejność trybów wszędzie: `ORDER = ['guess', 'path', 'grid']`.
- Brak identyfikatora osoby w zdarzeniach; IP tylko jako istniejący dzienny hash do limitu.
- Klient nie wysyła nic, gdy: `!SITE.built`, `?preview=`, `localStorage['umami.disabled']`, `navigator.webdriver`, UA HeadlessChrome/PhantomJS/Lighthouse.
- Klucze `ev:*` i `bd:*` wygasają po 400 dniach (`EVENT_RETENTION_DAYS = 400`).
- Przedziały czasu: `<1m`, `1-2m`, `2-5m`, `5-10m`, `10-20m`, `20m+`. Wiek archiwum: `1`, `2-7`, `8-30`, `31+`. Dni/serie: istniejące `RANGES` z progress.js.
- Próg „mało danych” = 20; etykieta trudności = ±15 pp od średniej % wygranych z okresu.
- Teksty gry w PL/EN/ES/FR (tu nie dochodzą nowe). Admin tylko po polsku.
- Każdy krok UI pokazany lokalnie (127.0.0.1:4321, zrzut 1280 px) i commit dopiero po „OK” właściciela. Push tylko na prośbę.
- Testy przeglądarkowe: `?notrack=1` + blokada hostów `*.umami.is`; nowe `/api/event` w testach tylko lokalny serwer.

## Review Focus

1. Zdarzenie z nieznanym polem / wartością spoza listy → 400 i zero zapisów (test w Task 1).
2. Data planszy spoza `[EARLIEST[mode], dziś UTC + 1]` → 400 (nie rośnie liczba kluczy) (Task 1).
3. API niedostępne / adblock / brak sendBeacon → gra działa, brak wyjątków w konsoli (Task 3, ręcznie z zablokowanym `/api/event`).
4. Okres bez danych albo mianownik < 20 → admin pokazuje „mało danych”, nie `NaN%` / dzielenie przez 0 (Task 5, test funkcji `summarize`).
5. Stary zapis gry bez `startedAt` → `finish` bez `secs`, bez wpisu czasu, reszta liczona (Task 3).

---

### Task 1: Logika zdarzeń w backendzie

**Files:**
- Modify: `api/_lib/core.js` (nowe eksporty niżej), `api/_lib/vercel.js` (`redisStore.bump`, `redisStore.hgetallMany`), `scripts/lib/stats-mock.js` (`memoryStore.bump`, `hgetallMany`)
- Create: `api/event.js`, `api/admin/events.js`
- Test: `scripts/test-events.mjs` (dopisać do `npm test`)

**Interfaces:**
- Produces:
  - `ORDER`, `EVENT_RETENTION_DAYS`, `EARLIEST = { guess: '2026-11-12', path: '2026-11-22', grid: '2026-10-17' }`
  - `eventFields(body, now: Date) → { day: string[], board: { key: string, fields: string[] } | null } | { error: string }` — czysta funkcja, cała walidacja.
  - `postEvent(body, ctx) → reply` (limit `RATE_LIMIT.event = 60`/min, potem `ctx.store.bump('ev:'+dzień, day, ttl)` i ewentualnie `bump(board.key, board.fields, ttl)`; 204).
  - `adminEvents(query{from,to}, ctx) → reply 200 { from, to, days: [{ date, ev: {pole: liczba} }], boards: { guess|path|grid: [{ date, ...liczniki }] } }`; okres max 400 dni, domyślnie ostatnie 7.
  - store: `bump(key, fields: string[], ttlSec) → void` (każde pole +1; to samo pole kilka razy = +n), `hgetallMany(keys) → object[]`.
- Body zdarzeń (`e` = nazwa) i pola (`M` = tryb, `L` = język):

| e | body | `ev:{dzień}` | `bd:{M}:{date}` |
|---|---|---|---|
| view | mode, lang, visitor new\|returning, days (string z RANGES lub '0') | `M.view.{visitor}`, `M.days.{days}`, `M.lang.{L}` | — |
| start | mode, lang, date | `M.start.{today\|archive}`, + `M.archive.age.{wiek}` gdy archive | `start` |
| finish | mode, lang, date, result won\|lost\|gave-up, tries int 1–500, score int 0–9 (tylko grid), secs int ≥0 opc., first bool, streak int opc., all bool | `M.finish.{today\|archive}.{result}`, `M.time.{bucket}` (tylko today i gdy secs), `streak.{range}` gdy first, `alldone` gdy all | `finish`, `{result}`, `tries` ×tries, `score.{n}`, `time.{bucket}` |
| share | mode, lang, date, method native\|copy, result | `M.share.{method}` | `share` |
| next | mode (skąd), to (tryb ≠ mode) | `next.{mode}.{to}` | — |
| guide | mode, auto bool, done bool | `guide.{M}.{auto?'auto':'button'}.{done?'done':'skip'}` | — |
| lang | mode, lang (z), to | `langswitch.{to}` | — |

  `today` = `date` ∈ {dziś UTC, wczoraj UTC} (gra skończona po północy); `tries` w `bd` dodawane przez powtórzenie pola `tries` (bump liczy wystąpienia) — max 500, więc dla Grida (≤9) i Path (≤5) to tanie; dla Guess przycinać do 50 i liczyć `tries` jako sumę przyciętą.

- [ ] **Step 1: Testy w `scripts/test-events.mjs`** — na `memoryStore`, `now` ustawione na `2026-12-01T12:00Z`:
  - `eventFields({e:'view',mode:'grid',lang:'pl',visitor:'new',days:'0'})` → `day` zawiera dokładnie `['grid.view.new','grid.days.0','grid.lang.pl']`, `board` null.
  - finish Grid today, won, tries 9, score 9, secs 130, first true, streak 5, all true → day ⊇ `grid.finish.today.won`, `grid.time.2-5m`, `streak.4-7`, `alldone`; board.key `bd:grid:2026-12-01`, fields ⊇ `finish`,`won`,`score.9`,`time.2-5m`, i 9× `tries`.
  - start z date `2026-11-20` (guess) → `guess.start.archive`, `guess.archive.age.8-30`.
  - Odrzucane (`error`): nieznane `e`; `mode:'chess'`; `lang:'de'`; `result:'draw'`; `score` dla guess; `date:'2026-11-11'` dla guess (przed EARLIEST); `date:'2026-12-03'`; `next` z `to === mode`; dodatkowe nieznane pole `foo`.
  - `postEvent` z błędem → 400 i `store.data.size === 0`.
  - Dwa `postEvent` finish → `adminEvents({from:'2026-12-01',to:'2026-12-01'})` daje `days[0].ev['grid.finish.today.won'] === 2` i `boards.grid[0].finish === 2`, a `Object.keys(boards)` w kolejności `ORDER`.
  - Stary zapis: finish bez `secs` → brak pól `*.time.*`, reszta jest.
- [ ] **Step 2:** `node scripts/test-events.mjs` → FAIL (brak eksportów).
- [ ] **Step 3:** Zaimplementować w `core.js`; `memoryStore.bump/hgetallMany` w JS; `redisStore.bump` = `EVAL` skryptu `for i=2,#ARGV do redis.call('HINCRBY',KEYS[1],ARGV[i],1) end redis.call('EXPIRE',KEYS[1],ARGV[1])` (ARGV[1]=ttl), `hgetallMany` = POST `${URL}/pipeline` z listą `['HGETALL',k]`. `api/event.js`: POST, `bodyOf` (sendBeacon wysyła `text/plain` — parsować string), `respond`. `api/admin/events.js`: jak `api/admin/stats.js`.
- [ ] **Step 4:** `npm test` → wszystkie PASS (stare testy też).
- [ ] **Step 5:** Pokazać diff; po OK commit `Zdarzenia gier: /api/event i /api/admin/events (liczniki w Redis)`.

### Task 2: Lokalny serwer admina — zdarzenia i dane przykładowe

**Files:**
- Modify: `scripts/admin-server.js` (`handleLive`), `scripts/lib/stats-mock.js` (`seed` dosiewa zdarzenia)

**Interfaces:**
- Consumes: `postEvent`, `adminEvents` z Task 1.
- Produces: lokalnie `POST /api/event`, `GET /api/admin/events?from&to[&source=live]` (live → `remoteAdmin('events?from=..&to=..')`, jak `stats`).

- [ ] **Step 1:** `seed(store, level)` dla 'low'/'high' generuje dla każdego dnia z planszą realistyczne zdarzenia przez `eventFields` + `bump` (view → ~65% start → ~80% finish → ~10% share; Grid trudniejszy; kilka dni archiwum; języki pl/en/es/fr), deterministycznie (`rng`).
- [ ] **Step 2:** Sprawdzenie: `npm run admin`, `curl "http://127.0.0.1:4321/api/admin/events?from=2026-11-25&to=2026-12-01"` po `POST /api/admin/seed {level:'low'}` → JSON z niezerowymi `days[].ev` i `boards.guess` jako pierwszym kluczem. Z `&source=live` → dane z lolconnect.net albo 502 z czytelnym błędem, gdy endpoint nie jest jeszcze wdrożony.
- [ ] **Step 3:** Commit po OK.

### Task 3: Klient — moduł EVENTS i podpięcie gier

**Files:**
- Modify: `site.js` (zamiana `TRACK` na `EVENTS`, zamiana bloku `visit` na `EVENTS.send('view', …)` tylko przy pierwszym wejściu dnia w tryb), `progress.js` (`started`/`finished` wysyłają przez EVENTS; usunąć Umami `*-start/*-finish/daily-streak/all-modes-done`), `guess.js`/`path.js`/`grid.js` (pole `startedAt` w stanie przy pierwszym ruchu; `share` przy btnShare/btnCopy), `today.js` (`next` na kliknięciu linku), `onboarding.js` (`guide` w `close`), `footer.js` (`lang` przed zmianą adresu)
- Test: `scripts/test-progress.mjs`

**Interfaces:**
- Produces: `EVENTS.send(e: string, data: object) → void` (dokłada `lang: SITE.lang`, `mode` bieżącej strony jeśli brak; `navigator.sendBeacon('api/event', JSON)`, fallback `fetch(..., {method:'POST', keepalive:true})`, wszystko w try/catch).
- `PROGRESS.started(mode, date)` i `PROGRESS.finished(mode, date, { result, tries, score?, startedAt? })` — sygnatury bez zmian poza opcjonalnym `startedAt`; `finished` liczy `secs`, `first`, `streak`, `all`.
- Dedup w `localStorage['lolc_ev']` = `{ "<mode>:<date>": "s"|"f", "share:<mode>:<date>:<method>": 1 }`, wpisy starsze niż 30 dni czyszczone przy zapisie.

- [ ] **Step 1: Testy w `test-progress.mjs`** (stub `EVENTS.send` zbierający wywołania): dwa `started('grid', d)` → jedno `start`; `finished` dla pierwszego trybu dnia → `first:true, streak:1`; po trzech trybach → ostatnie z `all:true`; `finished` bez `startedAt` → brak `secs`; brak jakiegokolwiek wywołania `umami`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implementacja zgodnie z Interfaces.
- [ ] **Step 4:** `npm test` → PASS. Ręcznie: zbudować (`node scripts/build-site.js`), lokalnie z `?notrack=1` sprawdzić brak wysyłek; z wyczyszczonym `umami.disabled` i zablokowanymi `*.umami.is`: zagrać Guess, udostępnić, przejść do Path przez okienko → w `/api/admin/events` pojawiają się `guess.view.*`, `guess.start.today`, `guess.finish.today.*`, `guess.share.copy`, `next.guess.path`. Z zablokowanym `/api/event` → zero błędów w konsoli.
- [ ] **Step 5:** Commit po OK.

### Task 4: Nowy układ panelu admina (bez Statystyk)

**Files:**
- Modify: `admin.html` (menu i strony), ewentualnie wydzielić `admin.css`/`admin.js` jeśli plik rośnie ponad ~1200 linii

**Interfaces:**
- Strony: `today` (Dziś, domyślna), `stats` (Statystyki — Task 5), `puzzles` (Zagadki, zakładki `guess|path|grid`), `settings` (Ustawienia). Istniejące funkcje tabel/akcji (`gridTable`, `guessTable`, `pathTable`, aktualizacja bazy, próg, linki stopki) przeniesione, nie przepisywane.

- [ ] **Step 1:** Menu: Dziś · Statystyki · Zagadki · Ustawienia; usunięta strona „Wygląd” z makietami; linki do gier w stopce menu w kolejności Guess, Ścieżka, Grid.
- [ ] **Step 2:** „Dziś”: dla każdego trybu (ORDER) karta: dzisiejsza zagadka, „gotowe do {data}” (czerwone, gdy < 3 dni zapasu), wczoraj: grało / % wygranych / udostępnienia (z `/api/admin/events` dla wczoraj, źródło live jeśli dostępne, inaczej „brak danych”). Pasek synchronizacji i „Opublikuj” zostają na górze.
- [ ] **Step 3:** „Zagadki”: zakładki w kolejności ORDER, jedna wspólna struktura nagłówka (zdanie + „?” z dawnym długim opisem); ustawienia puli Ścieżki zwinięte nad tabelą.
- [ ] **Step 4:** „Ustawienia”: baza graczy, próg licznika, linki w stopce.
- [ ] **Step 5:** Sprawdzenie: `npm run admin`, przejść wszystkie strony i akcje (🎲, 🗑, zmiana gracza, dolosuj, zapis progu, zapis linków) — działają jak wcześniej; zrzut 1280 px każdej strony dla właściciela. Commit po OK.

### Task 5: Strona Statystyki

**Files:**
- Modify: `admin.html` (strona `stats`)
- Create: `scripts/lib/stats-summary.js` (czysta funkcja używana przez admin, ładowana jako moduł) 
- Test: `scripts/test-events.mjs` (sekcja summarize)

**Interfaces:**
- Consumes: odpowiedź `adminEvents`.
- Produces: `summarize(data) → { totals, funnel: {guess|path|grid: [{step, n, pct}]}, boards: {mode: [{date, played, winPct, avgTries, avgScore?, typicalTime, label: 'trudna'|'normalna'|'łatwa'|null, lowData}]}, next, returning, streaks, langs, archive, guide, sentences: string[] }`.

- [ ] **Step 1: Testy summarize:** pusty okres → wszystkie `pct` null, `lowData` true, `sentences` zawiera „Brak danych w tym okresie”; lejek 100 view / 60 start / 50 finish / 30 won / 5 share → pct `[100,60,83,60,10]` (względem poprzedniego kroku); plansza z winPct 40 przy średniej 60 → `trudna`; typowy czas = przedział zawierający medianę.
- [ ] **Step 2:** `npm test` → FAIL; zaimplementować; → PASS.
- [ ] **Step 3:** UI: wybór okresu (Dziś / 7 / 30 / 90 dni) + źródło (lokalne / lolconnect.net); sekcje wg spec (Podsumowanie, Lejek, Plansze z sortowaniem data/trudność, Co robią po skończeniu, Powroty i serie, Pozostałe), każda: zdanie wniosku na górze, liczby, „?” z wyjaśnieniem. Stara tabela „Ukończone gry” i próg przeniesione (próg → Ustawienia).
- [ ] **Step 4:** Sprawdzenie na danych przykładowych brak/mało/dużo; zrzuty 1280 px; commit po OK.

### Task 6: Porządki i wdrożenie

- [ ] **Step 1:** `grep -rn "umami.track\|TRACK(" *.js` → tylko nic (poza skryptem odsłon w HTML i `lolcBeforeSend`).
- [ ] **Step 2:** `node scripts/build-site.js`, `npm test` → PASS.
- [ ] **Step 3:** Zaktualizować memory `shared-streak-and-events` (eventy już nie w Umami) i komentarze nagłówkowe w `core.js`, `site.js`, `progress.js`.
- [ ] **Step 4:** Końcowy przegląd całości; push dopiero na prośbę właściciela. Po wdrożeniu: jeden testowy `curl -X POST https://lolconnect.net/api/event` z błędnym body → 400 (nic nie zapisuje).
