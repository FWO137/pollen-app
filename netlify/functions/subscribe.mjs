import webpush from 'web-push';
import PollenLogic from '../../pollen-logic.js';
import { endpointKey } from '../lib/util.mjs';
import { error, json, readPost, storeFor, sanitizeSubscription, sanitizeLocation, ownsSubscription } from '../lib/api.mjs';

export default async (req, context) => {
  const { body, response } = await readPost(req);
  if (response) return response;
  const subscription = sanitizeSubscription(body.subscription);
  const location = sanitizeLocation(body.location);
  if (!subscription || !location || (body.allergens != null && !Array.isArray(body.allergens))) {
    return error(400, 'Invalid subscription payload');
  }

  const store = storeFor('push-subscriptions', context);
  const key = endpointKey(subscription.endpoint);
  const existing = await store.getWithMetadata(key, { type: 'json' });
  if (existing && !ownsSubscription(existing.data.subscription, subscription)) {
    return error(403, 'Subscription ownership mismatch');
  }
  const locationName = typeof body.locationName === 'string' ? body.locationName.trim().slice(0, 80) : null;
  const written = await store.setJSON(key, {
    subscription, location, locationName,
    allergens: PollenLogic.normalizeAllergenKeys(body.allergens),
    createdAt: existing?.data.createdAt ?? new Date().toISOString(),
  }, existing ? { onlyIfMatch: existing.etag } : { onlyIfNew: true });
  if (!written.modified) return error(409, 'Subscription changed; retry');

  // Only a successful first insert may send the confirmation.
  if (!existing) {
    try {
      webpush.setVapidDetails(process.env.VAPID_SUBJECT, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
      await webpush.sendNotification(subscription, JSON.stringify({
        title: 'Benachrichtigungen aktiviert',
        body: locationName
          ? `Du bekommst ab jetzt eine Nachricht, wenn sich die Pollenwerte für ${locationName} ändern.`
          : 'Du bekommst ab jetzt eine Nachricht, wenn sich deine Pollenwerte ändern.',
      }), { timeout: 5000, TTL: 300 });
    } catch (err) {
      console.error('confirmation push failed', err?.statusCode ?? 'unknown');
      if ([404, 410].includes(err?.statusCode)) {
        await store.delete(key);
        return error(410, 'Subscription expired');
      }
      // A transient confirmation failure must not discard a valid subscription.
      return json({ ok: true, confirmation: 'unconfirmed' });
    }
  }
  return json({ ok: true });
};

export const config = { rateLimit: { action: 'rate_limit', aggregateBy: ['ip'], windowSize: 60, windowLimit: 30 } };
