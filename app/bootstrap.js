// A classic deferred loader provides a visible recovery path even if the
// module graph or shared logic fails to load (offline/corrupt deployment).
(function () {
  'use strict';
  function showBootError() {
    document.getElementById('srStatus').textContent = 'App konnte nicht geladen werden.';
    const content = document.getElementById('content');
    content.innerHTML = '<div class="state-view"><p>App konnte nicht geladen werden.</p><p class="err-detail">Ein benötigtes Skript ist nicht verfügbar. Bitte Internetverbindung prüfen und neu laden.</p><button class="retry-btn" type="button">Neu laden</button></div>';
    content.querySelector('.retry-btn').addEventListener('click', () => location.reload());
  }
  if (!window.PollenLogic || typeof window.PollenLogic.makeHistoryEntry !== 'function') {
    showBootError();
    return;
  }
  import('./main.mjs').then(({ init }) => init()).catch(showBootError);
})();
