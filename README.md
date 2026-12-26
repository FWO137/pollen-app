# Pollenflug App

Static PWA for southern Germany and Austria, with Netlify Functions and Web Push.

## Develop and verify

- Node.js 24 (minimum 22.3), `npm ci`
- `npm test`: logic, service worker and mocked Netlify Functions
- `npx playwright install chromium`, then `npm run test:e2e`: browser regressions
- `npm audit --omit=dev --audit-level=high`: production dependency audit

CI runs on pull requests and pushes to main, with read-only repository access.
The repository ruleset **Protect main** requires a pull request into `main`
and a passing `test` and `audit` check. Admins are not exempt.

## Push API and deployment

The production deploy needs the existing `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY` and
`VAPID_PRIVATE_KEY` Netlify Function environment variables. Never commit the
private key. Do not rotate VAPID keys as part of this rollout.

- Subscribe: POST JSON with the browser's full `subscription.toJSON()`, location
  coordinates, optional city name and allergen filter. Only recognized browser
  push-service HTTPS endpoints and well-formed Web Push keys are accepted.
  Existing subscriptions must present their original keys to update.
- Unsubscribe: POST JSON with the same full `subscription`. Endpoint-only
  deletion is no longer accepted. Cached old clients can still revoke their
  local browser subscription; the next rejected push cleans up the server entry.
- History: GET with valid, bounded decimal lat/lon coordinates.
- Netlify native IP rate limits: 30 subscribe, 20 unsubscribe, 60 history requests
  per 60 seconds. Confirm enforcement in the deploy preview (availability can
  depend on the Netlify plan). Limits are not a substitute for authentication
  or a global storage quota; this app intentionally has no user accounts.
- Preview API writes use deploy-scoped Blobs. The scheduled job only runs on
  production. Tests use in-memory mocks and no real user subscriptions.

## Scheduled delivery

The 2-hour job uses a conditional-write lease and records an attempt before
sending each push. Explicit 429/5xx failures are retried on subsequent runs
(up to three attempts during the same Berlin calendar day); 404/410 remove
expired subscriptions. An ambiguous timeout or process interruption is not
re-sent automatically to favor avoiding duplicate notifications over
guaranteed delivery. A failed location doesn't stop others. No fresh data means
no history or baseline overwrite; unavailable and changed data sources don't
produce spurious rises. History still records available partial data.

The job has a soft time budget and rotates the starting location. Blobs and
the provider cannot offer atomic send + write or exactly-once push delivery;
at high subscriber counts use a durable queue and per-device delivery ledger
rather than the current location-level pending snapshot. Watch Netlify
function logs for failed locations and incomplete runs.

## Hosting

The only supported site is <https://pollen-check.netlify.app>.
Shell assets use site-root paths, and the DWD/ePIN proxies, push, history and
health endpoints are Netlify Functions. The GitHub Pages setting cannot be
changed from the repository contents, so the published project site remains.
`index.html` sends `*.github.io` visitors to the Netlify site before the app
boots. Netlify's content-security policy blocks that inline script, so the
production host is unchanged.

Phase 1 (validated push API, delivery checkpoints and CI) is already on `main`.
Ongoing checks are the hourly production health workflow and the Netlify
function logs. A healthy heartbeat does not prove that a device received a
push, and it stays healthy when nobody is subscribed. Real device delivery is
not covered by the mocked tests.

## Phase 2 — source freshness and data quality

The browser and scheduled function share `prepareForecast()` in
`pollen-logic.js`. Dates are calendar dates in Europe/Berlin; Open-Meteo is
requested with POSIX timestamps so daylight-saving transitions are interpreted
in the real time zone. Matching is by date, never by array index.

| Source | Meaning | Acceptance rule |
|---|---|---|
| DWD | Regional hazard-index **forecast** (0–3) | Parsed Berlin issue time at most 36 h old; current date must be within its issued today/tomorrow/day-after window. |
| LGL/ePIN | Station **measurement** (grains/m³) | Nearby station; intervals ending within the current Berlin day; latest valid interval per pollen at most 9 h old. Display the maximum of valid intervals ending today. |
| Open-Meteo/CAMS | Hourly **model forecast** (grains/m³) | Valid date in the requested seven-day window; retrieval at most 36 h old, with available-hour coverage shown as partial if incomplete. This is **retrieval age**, not model-run age. |

These are conservative **application policy** limits, not provider guarantees
or medical thresholds. They allow for delays around the providers' normal
publication cadence. A five-minute clock-skew tolerance applies. Negative,
non-numeric, non-finite, technically implausible (> 1,000,000 grains/m³) and
wrong-unit readings are unusable, never converted to zero. A real numerical
zero is valid. Invalid dates and malformed intervals are discarded.

The priority is current-day ePIN measurement, then current DWD forecast, then
Open-Meteo model data, **per pollen and date**. Missing values remain missing.
The app shows source/type and source-specific timestamp, the quantity of
available pollen types, partial model hours, and unavailable providers.
Open-Meteo's pollen forecast may only cover four days in season even when its
air-quality endpoint returns seven; unsupported days show no data.

Cached entries retain only their original source timestamp and expire by the
same rules. Legacy cache rows without provenance are not trusted as current;
the saved location and symptom diary remain. Offline data is visibly labelled,
expired entries are hidden, and data from a different location is never reused.
The scheduler also verifies the baseline and pending values' freshness before
sending and never treats a source switch as a real rise. Existing legacy
snapshots are re-baselined without a migration; the first valid run may
therefore suppress an alert while establishing provenance.

Provider documentation:
- [DWD pollen hazard index format and update cadence](https://opendata.dwd.de/climate_environment/health/alerts/Beschreibung_pollen_s31fg.pdf)
- [Bayerisches Landesamt für Gesundheit und Lebensmittelsicherheit — ePIN REST interface](https://epin.lgl.bayern.de/schnittstelle) (measurements normally provided every three hours; today's maxima and categories are calculated by this app).
- [Open-Meteo Air Quality API / CAMS ENSEMBLE](https://open-meteo.com/en/docs/air-quality-api) (pollen availability, timestamps, units; maxima and categories are calculated by this app).

Verify in the deploy preview with multiple locations, then test on an installed
PWA (source labels, day tabs, offline/reconnect). Mocked tests cannot guarantee
real-provider availability or live device push delivery; thresholds can be
tuned after observing actual provider update delays.

## Phase 3 — modular app and independent pollen history

The PWA is still static Vanilla JavaScript; no bundler, framework or new npm
dependency. Use HTTP(S) (for local development, `node tests/e2e/serve.mjs`);
native ES modules are not intended to run from a double-clicked `file://` URL.

- `index.html`: static page structure, metadata and script/style references
  (about 4 KB instead of 100 KB).
- `app/bootstrap.js` / `app/main.mjs`: boot error recovery and event wiring.
- `app/state.mjs` / `app/location.mjs`: application state, location picker
  and GPS; `app/api.mjs` / `app/forecast.mjs`: data access and orchestration.
- `app/storage.mjs`, `app/history.mjs`, `app/settings.mjs`, `app/push.mjs`:
  device cache/diary, history, preferences and notification subscription.
- `app/ui/` and `app/styles.css`: forecast, symptom, trend and status UI.
  Pure pollen/date/history rules remain shared with the backend in
  `pollen-logic.js`.

The service worker precaches all shell modules and styles; when changing
the shell, update its asset list and bump the cache version. The browser
CSP now prohibits inline scripts (dynamic style attributes remain allowed).
Tests check shell files, a missing module, and a real offline reload.

### History without notifications

- Every successful **current-day** forecast retrieval stores a validated
  daily snapshot on the device, even with no push subscription. These samples
  are keyed by the rounded location/source cell; the most recently used
  eight cells keep up to 90 **calendar** days, not 90 arbitrary readings.
  No new user coordinates, identifiers, symptom data or client-supplied
  pollen values are written to the server. Existing history reads send
  rounded coordinates only. The server history is also cached locally.
- A separate scheduled function, `collect-history.mjs`, collects the 17
  fixed reference cities in the app, in three bounded batches of at most
  six cities. It runs at minute 15 every two hours (one collection per city
  every six hours under normal scheduling), sharing DWD/ePIN requests within
  each run. It does not read push subscriptions or VAPID keys. At most 68
  extra city-specific model requests per day plus shared source requests.
  It is skipped in deploy previews. Check production logs after rollout.
- The existing push job still records samples for subscribed locations.
  Both jobs use a conditional-write history helper; concurrent writes keep
  the newest valid sample on a date, and a history write error does not
  block push delivery. The GET endpoint returns at most 90 calendar days;
  active histories are pruned on write. Inactive existing server blobs
  are filtered on read, not globally deleted.
- 7 / 30 / 90-day views use a continuous date axis with explicit missing
  days (not zero), both for overall/selected-allergen data and individual
  pollen. Tap a date for the snapshot value, source/capture information and
  the device-local symptom note. Older samples with valid source values
  but no documented capture time are labelled accordingly.
- No retrospective data is fabricated. Arbitrary GPS locations without a
  push subscription accumulate local samples when the app is used, not
  while it is closed. Automatic background collection without push is
  limited to the predefined reference cities. Symptoms remain
  device-local and date-based, not tied to a location; the chart is a
  comparison of recorded days, not a medical correlation analysis.

Existing forecast cache, diary, theme and allergen keys are unchanged.
There is no data migration or VAPID change. Before merging, verify the
Netlify deploy preview and an installed iOS PWA's offline reload and push
subscription. The live scheduled collector will only run after deployment;
automated function tests use fixtures and in-memory Blob stores.

### Phase 4: Betriebsstatus und Monitoring

Die Oberfläche ist ein responsives Dashboard (mobil und Desktop) mit
Tageskarten, Belastungsanzeige, manueller Ortswahl, Datenaktualisierung und
eigenem Betriebsstatus unter Einstellungen. Bestehende lokale Symptome,
Allergene, Historie und Push-Abonnements bleiben kompatibel.

- `GET /.netlify/functions/health` ist ein lesender, IP-ratenbegrenzter
  Endpunkt. Er meldet ausschließlich den Zustand und Zeitpunkt der beiden
  geplanten Jobs sowie aggregierte Quellenzustände **fester Referenzorte**.
  Keine Abo-Anzahlen, Standorte der Nutzer, Push-Endpunkte, Schlüssel oder
  Symptomdaten werden ausgegeben. Kein Live-Provider-Aufruf.
- Die Jobs speichern jeweils nur ihren letzten Lauf in `pollen-ops`.
  Interne strukturierte Logs zählen u. a. vom Push-Dienst angenommene,
  abgelaufene, wiederholbare, abgelehnte und unklare Versuche; eine Annahme
  durch den Dienst beweist **keine Zustellung auf einem Gerät**.
- Nach einem ersten Deploy meldet der Endpunkt bis zum ersten regulären
  Durchlauf beider Jobs 503 (initializing); auch veraltete (>195 Minuten),
  hängende (>3 Minuten), fehlgeschlagene oder eingeschränkte Jobs melden 503.
  Saisonbedingt fehlende verwertbare Daten allein lösen keinen Fehler aus.
  Quellenzustände beziehen sich auf die zuletzt geprüfte Referenzstadtgruppe.
  Deploy Previews nutzen getrennte Blobs und führen keine Produktionsjobs aus.
- `Production health` prüft stündlich (Minute 37 UTC) den Produktionsendpunkt
  mit zwei Wiederholungen und schlägt bei fortbestehendem Fehler fehl.
  Der Workflow läuft nach dem Merge auf dem Default-Branch; er ist auch
  manuell unter Actions startbar. Für E-Mail-/Web-Benachrichtigungen bei einem
  fehlgeschlagenen Lauf müssen die [GitHub-Actions-Benachrichtigungen](https://docs.github.com/en/actions/monitoring-and-troubleshooting-workflows/monitoring-workflows/notifications-for-workflow-runs)
  des zuständigen Accounts aktiv sein. Die App verschickt keine zusätzlichen
  Alarm-E-Mails und erzeugt keine Test-Pushs an Abonnenten.

### UI-Redesign „Klar“

Die Oberfläche nutzt eine ruhige Kartenfläche, die Schrift Plus Jakarta Sans
(selbst gehostet) und dezente botanische Illustrationen rechts in der
Tageskarte. Aktive Belastung zeigt Birkenkätzchen und Gräser, ruhige oder
fehlende Werte einen Winterzweig. Die 7-Tage-Prognose steht ohne seitliches
Scrollen nebeneinander. Ruhige Pollenarten erscheinen als Chips unter
„Kein Flug“, „Außerhalb der Saison“ und „Keine Daten“. Die Prognose- und
Verlaufsbalken visualisieren Kategorien, **keinen** einheitlichen
medizinischen Risikoindex. Quellenwarnungen bleiben sichtbar; die
detaillierten Herkunftsangaben lassen sich ausklappen. Fehlende Werte
bleiben ausdrücklich von einer bestätigten Null unterschieden.

Schrift und Illustrationen liegen lokal im App-Shell und werden mit ihm
gecacht; es gibt keine Laufzeitverbindung zu einem Font- oder Bilddienst.
App-Icon, API, Symptomdaten, Benachrichtigungen und Monitoring bleiben
unverändert.
