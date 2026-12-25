import PollenLogic from '../../pollen-logic.js';
import { fetchTodayPollens, locationSignature } from '../lib/pollen-helpers.mjs';
import { recordHistory } from '../lib/history-store.mjs';
import { storeFor, json } from '../lib/api.mjs';
import { beginOps, finishOps, countSources, sourceOutage } from '../lib/ops.mjs';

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
  const run = await beginOps(context, 'collect-history');
  const metrics = { scheduled: 0, saved: 0, failed: 0, noCurrentData: 0 };
  const sources = {};
  let status = 'failed';
  try {
    const cities = citiesForRun();
    metrics.scheduled = cities.length;
    const store = storeFor('pollen-history', context);
    const rawSources = new Map();
    await Promise.all(cities.map(async location => {
      try {
        const sample = await fetchTodayPollens(location, { rawSources });
        countSources(sources, sample.sourceStates);
        if (await recordHistory(store, locationSignature(location), sample)) metrics.saved++;
        else metrics.failed++;
      } catch (err) {
        countSources(sources, err?.sourceStates);
        if (err?.code === 'NO_CURRENT_DATA' && !Object.values(err.sourceStates).includes('unavailable')) metrics.noCurrentData++;
        else metrics.failed++;
      }
    }));
    status = metrics.failed === cities.length ? 'failed' : metrics.failed || sourceOutage(sources) ? 'degraded' : 'healthy';
    return json({ scheduled: cities.length, saved: metrics.saved, failed: cities.length - metrics.saved });
  } finally {
    await finishOps(context, 'collect-history', run, status, metrics, sources);
  }
};

export const config = { schedule: '15 */2 * * *' };
