# Pollenflug App

Static PWA for southern Germany and Austria, with Netlify Functions and Web Push.

## Develop and verify

- Node.js 24 (minimum 22.3), `npm ci`
- `npm test`: logic, service worker and mocked Netlify Functions
- `npx playwright install chromium`, then `npm run test:e2e`: browser regressions
- `npm audit --omit=dev --audit-level=high`: production dependency audit

CI runs on pull requests and pushes to main, with read-only repository access.
Use the CI test and audit jobs as required status checks in GitHub once the
workflow is registered. Branch protection is a repository setting, not a workflow.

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

## Before merging phase 1

1. Confirm CI test/audit pass.
2. On a Netlify deploy preview, verify rejection of invalid input and rate limits,
   and subscribe/unsubscribe a test PWA; confirm production Blobs are unchanged.
3. On a real installed iOS/Android PWA, verify confirmation push, location/filter
   changes, offline disable, and re-enable. Real provider delivery isn't covered
   by the mocked automated tests.
4. After rollout, monitor scheduled-function logs for timeouts, 429/5xx and
   expired subscriptions. No database or VAPID migration is required.
