export function setGlow(level) {
  document.getElementById('glowRing').className = `glow-ring l-${level}`;
}

// Concise status text for screen readers, decoupled from the (visually)
// rich markup #content re-renders on every state change.
export function announce(text) {
  const el = document.getElementById('srStatus');
  if (el) el.textContent = text;
}

export function showLoading() {
  setGlow('');
  document.getElementById('summary').style.display = 'none';
  document.getElementById('forecastBlock').hidden = true;
  document.getElementById('symptomSection').style.display = 'none';
  document.getElementById('content').innerHTML = `
    <div class="state-view">
      <div class="spinner"></div>
      <p>Pollendaten werden geladen …</p>
    </div>`;
  announce('Pollendaten werden geladen');
}

export function showError(msg) {
  setGlow('');
  document.getElementById('summary').style.display = 'none';
  document.getElementById('forecastBlock').hidden = true;
  document.getElementById('symptomSection').style.display = 'none';
  document.getElementById('content').innerHTML = `
    <div class="state-view">
      <p style="font-size:24px">⚠️</p>
      <p>Daten konnten nicht geladen werden.</p>
      <p class="err-detail"></p>
      <button class="retry-btn">Neu laden</button>
    </div>`;
  document.querySelector('#content .err-detail').textContent = msg;
  document.querySelector('#content .retry-btn').addEventListener('click', () => location.reload());
  announce('Fehler beim Laden der Pollendaten: ' + msg);
}
