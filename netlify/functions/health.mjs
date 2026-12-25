import { storeFor, json, error } from '../lib/api.mjs';
import { JOBS, publicHealth } from '../lib/ops.mjs';

export default async (req, context) => {
  if (req.method !== 'GET') return error(405, 'Method not allowed', { Allow: 'GET' });
  try {
    const store = storeFor('pollen-ops', context);
    const records = Object.fromEntries(await Promise.all(JOBS.map(async job => [job, await store.get(job, { type: 'json' })])));
    const health = publicHealth(records);
    return json(health, health.status === 'healthy' ? 200 : 503);
  } catch {
    return json(publicHealth({}), 503);
  }
};
export const config = { rateLimit: { action: 'rate_limit', windowLimit: 60, windowSize: 60, aggregateBy: ['ip'] } };
