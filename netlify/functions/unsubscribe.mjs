import { endpointKey } from '../lib/util.mjs';
import { error, json, readPost, storeFor, sanitizeSubscription, ownsSubscription } from '../lib/api.mjs';

export default async (req, context) => {
  const { body, response } = await readPost(req);
  if (response) return response;
  const subscription = sanitizeSubscription(body.subscription);
  if (!subscription) return error(400, 'Invalid subscription payload');
  const store = storeFor('push-subscriptions', context);
  const key = endpointKey(subscription.endpoint);
  const existing = await store.get(key, { type: 'json' });
  if (!existing) return json({ ok: true });
  if (!ownsSubscription(existing.subscription, subscription)) return error(403, 'Subscription ownership mismatch');
  await store.delete(key);
  return json({ ok: true });
};

export const config = { rateLimit: { action: 'rate_limit', aggregateBy: ['ip'], windowSize: 60, windowLimit: 20 } };
