const LABELS = { healthy: 'In Ordnung', running: 'Läuft gerade', initializing: 'Wartet auf ersten Lauf',
  stale: 'Letzter Lauf überfällig', failed: 'Fehler', degraded: 'Eingeschränkt' };
const SOURCE_LABELS = { available: 'Verfügbar', mixed: 'Teilweise verfügbar', unavailable: 'Nicht erreichbar',
  'no-current-data': 'Keine aktuellen Werte', 'not-checked': 'Nicht geprüft' };

export function initHealthUI() {
  const button = document.getElementById('healthCheckBtn');
  const result = document.getElementById('healthResult');
  button.addEventListener('click', async () => {
    button.disabled = true;
    result.textContent = 'Betriebsstatus wird geprüft …';
    try {
      const response = await fetch('/.netlify/functions/health', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      const data = await response.json();
      if (data.version !== 1 || ![200, 503].includes(response.status)) throw new Error();
      const push = LABELS[data.jobs?.['check-pollen']?.status];
      const history = LABELS[data.jobs?.['collect-history']?.status];
      if (!push || !history) throw new Error();
      const sources = ['dwd', 'lgl', 'om'].map((key, i) =>
        ['DWD', 'ePIN', 'Open-Meteo'][i] + ': ' + (SOURCE_LABELS[data.sources?.[key]] ?? 'Unbekannt'));
      result.textContent = 'Push-Aufgabe: ' + push + ' · Datensammlung: ' + history
        + '. Referenzorte: ' + sources.join(' · ') + '. Keine Prüfung der Zustellung an dein Gerät.';
    } catch {
      result.textContent = 'Betriebsstatus gerade nicht abrufbar. Bitte später erneut prüfen.';
    } finally { button.disabled = false; }
  });
}
