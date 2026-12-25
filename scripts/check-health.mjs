import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

export function evaluateHealth(httpStatus, payload) {
  const valid = payload?.version === 1 && payload.status === 'healthy' && httpStatus === 200
    && ['check-pollen', 'collect-history'].every(job => ['healthy', 'running'].includes(payload.jobs?.[job]?.status)
      && Number.isFinite(Date.parse(payload.jobs[job].startedAt)));
  return valid;
}

async function main() {
  const url = 'https://pollen-check.netlify.app/.netlify/functions/health';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'error', cache: 'no-store' });
      const result = await response.json();
      if (evaluateHealth(response.status, result)) {
        console.info('Production heartbeat healthy.');
        return;
      }
      const allowed = ['healthy', 'running', 'initializing', 'stale', 'degraded', 'failed'];
      const jobs = ['check-pollen', 'collect-history'].map(job => {
        const status = result?.jobs?.[job]?.status;
        return job + ': ' + (allowed.includes(status) ? status : 'unknown');
      });
      console.warn('Health check not healthy:', response.status, jobs.join(', '));
    } catch { console.warn('Health endpoint unavailable.'); }
    if (attempt < 3) await sleep(5000);
  }
  process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
