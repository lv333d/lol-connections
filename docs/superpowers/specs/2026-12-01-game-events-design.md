# Zdarzenia z gier we własnym backendzie + nowy, czytelny panel admina

Data: 2026-12-01 · Status: projekt do akceptacji

## Po co

Eventy w Umami (`visit`, `{tryb}-start`, `{tryb}-finish`, `daily-streak`, `all-modes-done`) mówią za mało i są
trudne do czytania: surowe tabele „pole = wartość”, bez numeru planszy, bez udostępnień, bez lejka. Do tego adblocki
blokują `*.umami.is`, więc część graczy w ogóle nie trafia do danych.

Cel: właściciel (nie-analityk) otwiera admina → „Statystyki” i bez liczenia w głowie widzi odpowiedzi na pytania:

- Ilu ludzi przyszło, ilu zagrało, ilu skończyło, ilu udostępniło wynik — w każdym trybie?
- Która plansza była za trudna / za łatwa?
- Czy ludzie wracają i czy po jednym trybie grają w kolejny?
- Ile trwa gra, w jakich językach grają, czy ktoś gra w archiwum, czy przewodnik jest oglądany do końca?

## Cele / poza zakresem / anty-cele

Cele
- Zdarzenia gier idą na `lolconnect.net/api/event` (ten sam backend co licznik „N graczy zagrało dzisiaj”).
- Backend przechowuje **tylko zagregowane liczniki** (dzień × tryb × wartość), nic per osoba.
- Panel admina pokazuje to zdaniami po polsku + procentami + prostymi tabelami.

Poza zakresem
- Ruch na stronie (odsłony, źródła, kraje, urządzenia) — zostaje w Umami.
- Publiczne API / widok statystyk poza adminem.
- Statystyki pojedynczych komórek Grida i konkretnych typowań graczy.

Anty-cele (porażka, nawet jeśli „działa”)
- Liczenie ruchu właściciela i testów (`?notrack=1`, webdriver/headless, `?preview=`) — musi być wyłączone tak jak dziś w Umami.
- Jakikolwiek identyfikator osoby w zdarzeniach (bez `lolc_device`, bez IP poza istniejącym dziennym hashem do limitu zapytań).
- Gra, która zwalnia albo psuje się, gdy API nie odpowiada.
- Rachunek za Upstash wymykający się spod kontroli.

## Rozważone podejścia

1. **Własny backend dla gier, Umami do ruchu (wybrane).** Pełne dane mimo adblocków, dowolna struktura, panel
   po polsku. Koszt: kod backendu + admina, komendy Redis.
2. Wszystko w Umami + jego API w adminie. Mniej kodu, ale adblocki nadal ucinają dane, a dane zdarzeń Umami są
   płaskie (trudność planszy, lejek trzeba by składać po stronie admina z ograniczonych zapytań).
3. PostHog. Gotowe lejki/retencja, ale ciężki skrypt, kolejne narzędzie z trudnym UI i również blokowany przez adblocki.

Właściciel wybrał 1.

## Zdarzenia (klient)

Jeden moduł w `site.js` zastępuje `TRACK`: `EVENTS.send(name, data)` → `navigator.sendBeacon('api/event', json)`
(fallback: `fetch` z `keepalive`). Nie wysyła nic, gdy: strona niezbudowana (`!SITE.built`), `?preview=`,
`localStorage['umami.disabled']` (to samo `?notrack=1` co dziś — jedna flaga wyłącza oba), `navigator.webdriver`
lub HeadlessChrome/Lighthouse. Błędy są ignorowane.

Wspólne pola: `mode` (grid|guess|path), `lang` (pl|en|es|fr — język strony).

| Zdarzenie | Kiedy | Dodatkowe pola |
|---|---|---|
| `view` | pierwsze wejście danego dnia w danym trybie (wg `lolc_visits`, które już wie, czy dziś jest zapisane) | `visitor`: new / returning (ta sama logika `lolc_visits` co dziś), `days`: przedział dni grania w tym trybie |
| `start` | pierwszy ruch w planszy | `date` planszy |
| `finish` | koniec gry (po zapisie stanu) | `date`, `result` won/lost/gave-up, `tries`, `score` (Grid 0–9), `secs` (czas od pierwszego ruchu), `first`: czy to pierwsza ukończona gra dzisiaj (wtedy też `streak`), `all`: czy właśnie ukończono wszystkie 3 dzisiejsze |
| `share` | klik „Udostępnij” / „Kopiuj” | `date`, `method` native/copy, `result` |
| `next` | klik w inny tryb w okienku „Zagraj też dzisiaj” | `to` (tryb docelowy) |
| `guide` | zamknięcie przewodnika | `auto` (otworzył się sam / z przycisku), `done` (dotarł do ostatniego kroku) |
| `lang` | zmiana języka w przełączniku | `to` |

Deduplikacja po stronie klienta: `start` i `finish` raz na tryb i datę planszy (flaga w istniejących zapisach gry
albo w `lolc_ev`), `share` raz na tryb, datę i metodę. Bez identyfikatora urządzenia.

Czas `secs`: moment pierwszego ruchu zapisywany w stanie gry (nowe pole, stare zapisy bez niego → `secs` pomijane).
Czas między przeładowaniami się sumuje jako „od pierwszego ruchu do końca” — to wystarcza do przedziałów.

Archiwum: `date` ≠ dzisiaj → serwer liczy to jako grę w archiwum i zapisuje wiek planszy w przedziałach
(1, 2–7, 8–30, 31+ dni).

## Serwer

`POST /api/event` (`api/event.js` + logika w `api/_lib/core.js`, tak jak `result`).

- `date` planszy przyjmowana tylko z zakresu od pierwszej planszy trybu do dziś (bez pobierania planszy) — inaczej
  ktoś mógłby tworzyć dowolnie wiele kluczy `bd:*`.
- Ścisła walidacja: tylko znane nazwy zdarzeń i wartości z białej listy; liczby przycinane do przedziałów
  na serwerze (`tries`, `secs`, `days`, `streak`). Nieznane → 400, bez zapisu.
- Limit zapytań na dzienny hash IP jak w `result` (osobny próg, np. 60/min).
- Zapis przez nową metodę magazynu `bump(key, fields, ttl)`: w Redisie jedno wywołanie Lua `EVAL` (wszystkie `HINCRBY`
  + `EXPIRE`), w `memoryStore` zwykły JS. Testy sprawdzają logikę, nie emulację Lua. (Jak Upstash liczy `EVAL` —
  do potwierdzenia w ich dokumentacji przed liczeniem kosztów.)
- Klucze:
  - `ev:{dzień UTC}` — hash liczników dnia, pola typu `grid.view.new`, `grid.start`, `grid.finish.won`,
    `grid.time.2-5m`, `share.grid.copy`, `next.guess>grid`, `lang.pl`, `guide.grid.auto.done`, `streak.4-7`, `all-done` itd.
  - `bd:{tryb}:{data planszy}` — hash planszy: `start`, `finish`, `won`, `lost`, `gaveup`, suma `tries`,
    przedziały czasu, rozkład `score` (Grid), `share`. Daje trudność konkretnej planszy, także gdy ktoś gra w nią z archiwum.
  - Oba wygasają po **400 dniach**.
- `GET /api/admin/events?from&to` (Bearer `ADMIN_TOKEN`): zsumowane `ev:*` z okresu + `bd:*` dla plansz z okresu.
  Odczyty idą przez endpoint pipeline Upstash (jedno zapytanie HTTP na wiele kluczy), nie po kolei — 90 dni to
  ~360 kluczy. Lokalny serwer admina odpowiada tym samym z pamięci (dane przykładowe: brak / mało / dużo) i, jak
  `/api/admin/stats`, przekazuje zapytanie do lolconnect.net przy źródle „na żywo”.
- Istniejące `/api/result` i licznik „N graczy zagrało dzisiaj” zostają bez zmian.

## Umami

Usunąć z kodu wszystkie własne eventy (`visit`, `*-start`, `*-finish`, `daily-streak`, `all-modes-done`) i `TRACK`.
Skrypt Umami zostaje do odsłon. Historia starych eventów zostaje w Umami.

## Panel admina → „Statystyki”

Na górze: wybór okresu (Dziś / 7 dni / 30 dni / 90 dni) i istniejący wybór źródła (lokalne / lolconnect.net).
Każda sekcja zaczyna się jednym zdaniem z wnioskiem, pod nim liczby. Przy każdej sekcji „?” z wyjaśnieniem, skąd
liczby i czego nie obejmują.

1. **Podsumowanie** — kafelki: odwiedziny, w tym nowi / powracający; gry ukończone; udostępnienia; „wszystkie 3 tryby
   tego samego dnia”. Zdanie: „W ostatnich 7 dniach 1 240 wejść, 38% to nowi gracze. 9 na 100 graczy udostępniło wynik.”
2. **Lejek per tryb** (tylko dzisiejsze plansze; archiwum osobno w p. 6) — poziome paski: Weszło → Zaczęło → Skończyło → Wygrało → Udostępniło, z % względem poprzedniego
   kroku. Zdanie z największym „odpadem”: „Na Gridzie najwięcej osób odpada przed pierwszym ruchem (41%).”
3. **Plansze** — tabela per tryb: data, #, grało, % wygranych, średnio prób (Grid: średni wynik /9), typowy czas,
   etykieta „trudna / łatwa / normalna” względem średniej z okresu (np. ±15 pp). Sortowanie po dacie lub trudności.
4. **Co robią po skończeniu** — „Po Guess the Pro 31% przechodzi do kolejnego trybu (Grid 20%, Ścieżka 11%).”
5. **Powroty i serie** — rozkład `days` (jak często wracają) i `streak` przy pierwszej grze dnia.
6. **Pozostałe** — języki (% gier), archiwum (ile gier, jak stare plansze), przewodnik (ile otwarć, ile do końca).

Liczby < 20 w mianowniku: % pokazane wyszarzone z dopiskiem „mało danych”.

## Kolejność trybów

Wszędzie — w adminie, w statystykach, w tabelach i w danych z API — kolejność to **Guess the Pro, Ścieżka kariery, Grid**
(tak jak w grze).

## Nowy układ całego panelu admina

Właściciel pozwolił zmienić panel od podstaw, żeby był czytelniejszy. Dziś jest 6 stron w menu (Przegląd, 3 osobne
strony trybów, Statystyki, Wygląd ze starymi makietami z etapu 1). Proponowany układ — 4 strony:

1. **Dziś** (strona startowa) — odpowiada na „czy wszystko gra?”: dla każdego trybu dzisiejsza zagadka i do kiedy są
   gotowe kolejne (zielone / czerwone ostrzeżenie), wczorajsze 3 liczby (grało, % wygranych, udostępnienia) z odnośnikiem
   do Statystyk, stan synchronizacji i przycisk „Opublikuj na stronę”, gdy są niewysłane zmiany.
2. **Statystyki** — sekcje opisane wyżej.
3. **Zagadki** — jedna strona z zakładkami Guess / Ścieżka / Grid i tą samą tabelą dni (dzień, #, odpowiedź, akcje
   🎲/🗑/zmień), zamiast trzech różnych stron. Ustawienia puli danego trybu (np. próg Ścieżki) zwinięte nad tabelą.
4. **Ustawienia** — baza graczy (aktualizacja z Leaguepedii), próg licznika „N graczy zagrało dzisiaj”, linki w stopce.

Znika: strona „Wygląd” z makietami z etapu 1 (już wdrożone), powtórzone długie opisy na górze stron (zostaje jedno
zdanie + „?” z detalami). Wygląd zostaje w obecnym stylu (ciemny, złote akcenty), tylko porządkowany: większe liczby,
mniej tekstu, statusy kolorem. Szczegóły wyglądu pokazane lokalnie do akceptacji przed commitem.

## Testy

- `scripts/test-stats.mjs`: walidacja `/api/event` (białe listy, przedziały, limit), agregacja na `memoryStore`,
  `admin/events` sumuje okres poprawnie. `memoryStore` dostaje odpowiednik skryptu Lua (ta sama logika w JS,
  bo lokalnie nie ma Redisa).
- `scripts/test-progress.mjs`: deduplikacja `start`/`finish`, flagi `first`/`all`.
- Ręcznie: lokalny admin z danymi przykładowymi, zrzuty 1280 px, a przed wdrożeniem stub sieci zgodnie z zasadą
  „żadnego ruchu testowego w statystykach”.

## Decyzje podjęte przeze mnie (do sprawdzenia)

- Jedna flaga `?notrack=1` wyłącza i Umami, i nowe zdarzenia.
- Przechowywanie 400 dni (pozwala porównać rok do roku; hashe są małe).
- Bez identyfikatora urządzenia w zdarzeniach; deduplikacja tylko w przeglądarce (ktoś czyszczący dane policzy się
  podwójnie — akceptowalne).
- Próg „mało danych” = 20, etykieta trudności = ±15 punktów procentowych od średniej.
- Kolejność wdrożenia: serwer + testy → klient → nowy układ admina → statystyki w adminie → usunięcie eventów Umami;
  każdy krok do przejrzenia lokalnie.
- Admin zostaje lokalny (127.0.0.1:4321); dane na żywo czyta z lolconnect.net przez `ADMIN_TOKEN` z `.env.local`.

## Otwarte

- Koszt Upstash: każde zdarzenie ≈ 1 komenda, gracz ≈ 4–6 zdarzeń dziennie. Do sprawdzenia w konsoli Upstash
  obecne zużycie i plan przed wdrożeniem na produkcję.
