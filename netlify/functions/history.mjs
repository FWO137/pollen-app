import { readHistory } from '../lib/history-store.mjs';
import { locationSignature } from '../lib/pollen-helpers.mjs';
import { error, json, storeFor, validCoordinates } from '../lib/api.mjs';

export default async (req, context) => {
  if (req.method !== 'GET') return error(405, 'Method not allowed', { Allow: 'GET' });
  const params = new URL(req.url).searchParams;
  const parse = (key) => {
    const values = params.getAll(key);
    return values.length === 1 && /^-?\d+(?:\.\d+)?$/.test(values[0]) ? Number(values[0]) : NaN;
  };
  const lat = parse('lat'), lon = parse('lon');
  if (!validCoordinates(lat, lon)) return error(400, 'Invalid lat/lon');
  const history = await readHistory(storeFor('pollen-history', context), locationSignature({ lat, lon }));
  return json({ history });
};

export const config = { rateLimit: { action: 'rate_limit', aggregateBy: ['ip'], windowSize: 60, windowLimit: 60 } };
