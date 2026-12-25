import { randomUUID } from 'node:crypto';
import webpush from 'web-push';
import PollenLogic from '../../pollen-logic.js';
import { fetchTodayPollens, locationSignature } from '../lib/pollen-helpers.mjs';
import { storeFor, sanitizeSubscription, sanitizeLocation, ownsSubscription, json } from '../lib/api.mjs';

const { overallLevel, diffTodayPollens, formatChangeNotification, normalizeAllergenKeys, isFreshPollenEntry, pollenCoverage } = PollenLogic;
const HISTORY_DAYS_KEPT = 14;
const MAX_ATTEMPTS = 3;
const LEASE_MS = 90_000; // longer than Netlify's scheduled-function execution limit
const RUN_BUDGET_MS = 22_000;

async function recordHistory(store, sig, dateStr, pollens) {
  const history = (await store.get(sig, { type: 'json' })) ?? [];
  const entry = { date: dateStr, overall: overallLevel(pollens), pollens, coverage: pollenCoverage(pollens) };
  const idx = history.findIndex((h) => h.date === dateStr);
  if (idx >= 0) history[idx] = entry; else history.push(entry);
  history.sort((a, b) => a.date.localeCompare(b.date));
  await store.setJSON(sig, history.slice(-HISTORY_DAYS_KEPT));
}

// CAS lease protects history/snapshot writes from overlapping scheduler runs.
// The expiry recovers from a killed invocation; CAS release cannot unlock a
// newer invocation. A cursor rotates the starting location between busy runs.
async function acquireLease(store) {
  const previous = await store.getWithMetadata('run', { type: 'json' });
  if (previous?.data.expiresAt > Date.now()) return null;
  const lease = { owner: randomUUID(), expiresAt: Date.now() + LEASE_MS, cursor: previous?.data.cursor ?? null };
  const result = await store.setJSON('run', lease, previous
    ? { onlyIfMatch: previous.etag } : { onlyIfNew: true });
  return result.modified ? { ...lease, etag: result.etag } : null;
}

// A pending attempt is checkpointed BEFORE calling the push provider.
// On a hard crash the outcome is unknowable, so we suppress duplicate
// attempts rather than promise impossible exactly-once delivery.
// Explicit 429/5xx failures release the reservation for a bounded retry.
async function deliverChanges({ subs, subsStore, snapStore, sig, snapshot, freshPollens, locationName, deadline }) {
  const notifiedKeys = snapshot.notifiedKeys ?? [];
  const pending = snapshot.pending?.dateStr === snapshot.dateStr ? snapshot.pending : null;
  const basePollens = snapshot.pollens;
  const targetPollens = pending?.pollens ?? freshPollens;
  const delivered = new Set(pending?.deliveredKeys ?? []);
  const changeKeys = new Set(pending?.changeKeys ?? []);
  const attempts = new Map(Object.entries(pending?.attempts ?? {}));
  const checkpoint = () => ({
    dateStr: snapshot.dateStr, pollens: basePollens, notifiedKeys,
    pending: { dateStr: snapshot.dateStr, pollens: targetPollens,
      changeKeys: [...changeKeys], deliveredKeys: [...delivered], attempts: Object.fromEntries(attempts) },
  });
  const sends = [];
  for (const sub of subs) {
    if (delivered.has(sub.key)) continue;
    const changes = diffTodayPollens(basePollens, targetPollens, {
      keys: sub.allergens, skipKeys: notifiedKeys,
    }).filter(({ key }) => basePollens?.[key] && targetPollens?.[key]
      && basePollens[key].source === targetPollens[key].source
      && isFreshPollenEntry(basePollens[key], snapshot.dateStr)
      && isFreshPollenEntry(targetPollens[key], snapshot.dateStr));
    if (!changes.length) continue;
    for (const change of changes) changeKeys.add(change.key);
    const { title, body } = formatChangeNotification(changes,
      overallLevel(targetPollens, sub.allergens), sub.locationName || locationName, pollenCoverage(targetPollens, sub.allergens));
    sends.push({ sub, title, body });
  }

  let retryableFailure = false;
  for (const { sub, title, body } of sends) {
    if (Date.now() + 5000 >= deadline) { retryableFailure = true; break; }
    // Re-check that this device is still subscribed, at the same place
    // and with the same filter. An unsubscribe or move may race this job.
    const current = await subsStore.get(sub.key, { type: 'json' });
    const loc = sanitizeLocation(current?.location);
    if (!loc || locationSignature(loc) !== sig ||
        !ownsSubscription(current.subscription, sub.subscription) ||
        JSON.stringify(normalizeAllergenKeys(current.allergens)) !== JSON.stringify(sub.allergens)) {
      delivered.add(sub.key);
      continue;
    }

    attempts.set(sub.key, (attempts.get(sub.key) ?? 0) + 1);
    delivered.add(sub.key);
    await snapStore.setJSON(sig, checkpoint());
    try {
      await webpush.sendNotification(sub.subscription, JSON.stringify({ title, body }), { timeout: 5000, TTL: 3600 });
    } catch (err) {
      const code = err?.statusCode;
      if (code === 404 || code === 410) {
        await subsStore.delete(sub.key);
      } else if ((code === 429 || (code >= 500 && code <= 599)) && attempts.get(sub.key) < MAX_ATTEMPTS) {
        delivered.delete(sub.key);
        retryableFailure = true;
        await snapStore.setJSON(sig, checkpoint());
      }
      console.error('push delivery failed', code ?? 'unknown');
    }
  }

  if (retryableFailure) return { status: 'delivery-failed', snapshot: checkpoint() };
  // Preserve last known per-pollen values during partial source outages.
  const nextPollens = { ...basePollens };
  for (const [key, value] of Object.entries(targetPollens)) {
    if (isFreshPollenEntry(value, snapshot.dateStr)) nextPollens[key] = value;
  }
  return {
    status: pending || sends.length ? 'notified' : 'no-change',
    changes: changeKeys.size,
    snapshot: { dateStr: snapshot.dateStr, pollens: nextPollens,
      notifiedKeys: [...new Set([...notifiedKeys, ...changeKeys])] },
  };
}

export default async (_req, context) => {
  // Scheduled invocations are production only; never run a preview job
  // against real subscriber data.
  if (context?.deploy?.context && context.deploy.context !== 'production') return json({ status: 'preview-skipped' });
  const lockStore = storeFor('pollen-job-lock', context);
  const lease = await acquireLease(lockStore);
  if (!lease) return json({ status: 'already-running' });
  let cursor = lease.cursor;
  const deadline = Date.now() + RUN_BUDGET_MS;
  try {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    const subsStore = storeFor('push-subscriptions', context);
    const snapStore = storeFor('pollen-snapshots', context);
    const historyStore = storeFor('pollen-history', context);
    const { blobs } = await subsStore.list();
    if (!blobs.length) return new Response('no subscriptions', { status: 200 });

    // Group valid subscriptions by rounded location. Validate legacy
    // records too, before any outbound request can reach an endpoint.
    const byLocation = new Map();
    for (const { key } of blobs) {
      const record = await subsStore.get(key, { type: 'json' });
      const subscription = sanitizeSubscription(record?.subscription);
      const location = sanitizeLocation(record?.location);
      if (!subscription || !location) continue;
      const sig = locationSignature(location);
      if (!byLocation.has(sig)) byLocation.set(sig, { location, locationName: record.locationName, subs: [] });
      byLocation.get(sig).subs.push({ key, subscription,
        allergens: normalizeAllergenKeys(record.allergens), locationName: record.locationName });
    }
    const signatures = [...byLocation.keys()].sort();
    const start = signatures.findIndex(sig => sig > cursor);
    const ordered = start > 0 ? [...signatures.slice(start), ...signatures.slice(0, start)] : signatures;
    const results = [];
    const sourceHealth = {};
    for (const sig of ordered) {
      if (Date.now() + 5000 >= deadline) break;
      cursor = sig;
      const { location, locationName, subs } = byLocation.get(sig);
      try {
        const { dateStr, pollens, sourceStates } = await fetchTodayPollens(location);
        for (const [source, status] of Object.entries(sourceStates)) {
          const key = source + ':' + status;
          sourceHealth[key] = (sourceHealth[key] ?? 0) + 1;
        }
        await recordHistory(historyStore, sig, dateStr, pollens);
        const snapshot = await snapStore.get(sig, { type: 'json' });
        if (!snapshot || snapshot.dateStr !== dateStr) {
          await snapStore.setJSON(sig, { dateStr, pollens, notifiedKeys: [] });
          results.push({ sig, status: 'baseline-set' });
          continue;
        }
        const outcome = await deliverChanges({ subs, subsStore, snapStore, sig, snapshot,
          freshPollens: pollens, locationName, deadline });
        await snapStore.setJSON(sig, outcome.snapshot);
        results.push({ sig, status: outcome.status, changes: outcome.changes });
      } catch {
        // Never advance the baseline on unavailable or failed data.
        console.error('pollen location check failed');
        results.push({ sig, status: 'fetch-failed' });
      }
    }
    console.info('pollen run', { locations: signatures.length, processed: results.length,
      failed: results.filter(r => ['fetch-failed', 'delivery-failed'].includes(r.status)).length, sourceHealth });
    return json(results);
  } finally {
    await lockStore.setJSON('run', { owner: lease.owner, expiresAt: 0, cursor }, { onlyIfMatch: lease.etag });
  }
};

export const config = { schedule: '0 */2 * * *' };
