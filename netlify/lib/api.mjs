import { ECDH, timingSafeEqual } from 'node:crypto';
import { getStore, getDeployStore } from '@netlify/blobs';
import PollenLogic from '../../pollen-logic.js';

const MAX_BODY_BYTES = 8192;
const DWD_REGIONS = new Set(Object.values(PollenLogic.LOCATIONS).map((loc) => loc.dwd));

// Deploy previews must not mutate production subscriptions or history.
export function storeFor(name, context) {
  return context?.deploy?.context && context.deploy.context !== 'production'
    ? getDeployStore(name, { consistency: 'strong' })
    : getStore(name, { consistency: 'strong' });
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

export function error(status, message, headers) {
  return json({ error: message }, status, headers);
}

export async function readPost(req) {
  if (req.method !== 'POST') return { response: error(405, 'Method not allowed', { Allow: 'POST' }) };
  const origin = req.headers.get('origin');
  if ((origin && origin !== new URL(req.url).origin) || req.headers.get('sec-fetch-site') === 'cross-site') {
    return { response: error(403, 'Cross-origin request rejected') };
  }
  if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return { response: error(415, 'Expected application/json') };
  }
  if (Number(req.headers.get('content-length')) > MAX_BODY_BYTES) {
    return { response: error(413, 'Payload too large') };
  }
  try {
    const reader = req.body?.getReader();
    if (!reader) throw new Error('Empty payload');
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return { response: error(413, 'Payload too large') };
      }
      chunks.push(value);
    }
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid object');
    return { body };
  } catch {
    return { response: error(400, 'Invalid JSON payload') };
  }
}

function decodeKey(value, bytes) {
  if (typeof value !== 'string' || value.length > 100 || !/^[A-Za-z0-9_-]+={0,2}$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== bytes || decoded.toString('base64url') !== value.replace(/=+$/, '')) return null;
  return decoded;
}

// Only recognized browser push-service hosts, not arbitrary outbound URLs.
function validEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 2048 || /[\s\\]/.test(endpoint)) return false;
  try {
    const url = new URL(endpoint);
    const host = url.hostname;
    const allowed = host === 'fcm.googleapis.com'
      || host === 'updates.push.services.mozilla.com'
      || host.endsWith('.push.services.mozilla.com')
      || host === 'web.push.apple.com'
      || host.endsWith('.push.apple.com')
      || host.endsWith('.notify.windows.com');
    return allowed && url.protocol === 'https:' && !url.username && !url.password
      && !url.port && !url.hash && url.pathname !== '/';
  } catch { return false; }
}

export function sanitizeSubscription(raw) {
  if (!validEndpoint(raw?.endpoint)) return null;
  const p256dh = decodeKey(raw.keys?.p256dh, 65);
  const auth = decodeKey(raw.keys?.auth, 16);
  if (!p256dh || p256dh[0] !== 4 || !auth) return null;
  try { ECDH.convertKey(p256dh, 'prime256v1'); } catch { return null; }
  const expiry = raw.expirationTime;
  if (expiry != null && (!Number.isFinite(expiry) || expiry < 0)) return null;
  return { endpoint: raw.endpoint, expirationTime: expiry ?? null,
    keys: { p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') } };
}

export function ownsSubscription(stored, incoming) {
  const clean = sanitizeSubscription(stored);
  if (!clean || clean.endpoint !== incoming.endpoint) return false;
  return ['p256dh', 'auth'].every((key) =>
    timingSafeEqual(Buffer.from(clean.keys[key]), Buffer.from(incoming.keys[key])));
}

export function validCoordinates(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon)
    && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

export function sanitizeLocation(location) {
  if (!validCoordinates(location?.lat, location?.lon)) return null;
  const { lat, lon, country, dwd } = location;
  if (country != null && !['DE', 'AT'].includes(country)) return null;
  if (dwd != null && (!DWD_REGIONS.has(dwd) || country !== 'DE')) return null;
  return { lat, lon, country: country ?? null, dwd: dwd ?? null,
    lgl: PollenLogic.nearestLglStation(lat, lon)?.id ?? null };
}

