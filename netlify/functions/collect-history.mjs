import PollenLogic from '../../pollen-logic.js';
import { fetchTodayPollens, locationSignature } from '../lib/pollen-helpers.mjs';
import { recordHistory } from '../lib/history-store.mjs';
import { storeFor, json } from '../lib/api.mjs';

// No user location registry and no push credentials. Collect only the 17
// fixed reference cities already in the app. Partition deterministically
// into three batches (max six cities per run) at minute 15, every 2 hours.
// Each city is checked every 6 hours under normal scheduling. DWD/ePIN
// HTTP requests are shared within each run; OM stays per city.
export function citiesForRun(reference = new Date()) {
  const shard = Math.floor(reference.getUTCHours() / 2) % 3;
  return Object.values(PollenLogic.LOCATIONS).filter((_, i) => i % 3 === shard);
}

export default async (_req, context) => {
  if (context?.deploy?.context && context.deploy.context !== 'production') return json({ status: 'preview-skipped' });
  const cities = citiesForRun();
  const store = storeFor('pollen-history', context);
  const rawSources = new Map();
  const outcomes = await Promise.allSettled(cities.map(async location => {
    const sample = await fetchTodayPollens(location, { rawSources });
    return recordHistory(store, locationSignature(location), sample);
  }));
  const saved = outcomes.filter(r => r.status === 'fulfilled' && r.value).length;
  // No subscriber information, coordinates or secrets in the logs.
  console.info('reference history run', { scheduled: cities.length, saved, failed: cities.length - saved });
  return json({ scheduled: cities.length, saved, failed: cities.length - saved });
};

export const config = { schedule: '15 */2 * * *' };
