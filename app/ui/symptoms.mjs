import { SYMPTOM_LEVELS, SYMPTOM_LABELS_DE, SYMPTOM_NOTE_MAX, localDateStr, upsertSymptomEntry } from '../logic.mjs';
import { state } from '../state.mjs';
import { saveSymptoms } from '../storage.mjs';
import { announce } from './status.mjs';

// ─── Symptom diary card ──────────────────────────────────────────────────────
// "Wie fühlst du dich heute?" — one entry per local calendar day. Tapping
// a severity saves immediately (together with the optional note). Once
// today has an entry the card collapses to a one-line summary; tapping
// that reopens the editor pre-filled, and saving again replaces the
// day's entry (upsertSymptomEntry()).
export function renderSymptomSection() {
  const section = document.getElementById('symptomSection');
  if (!section) return;
  const today = localDateStr();
  if (state.symptomDay !== today) state.symptomEditing = false; // new day, fresh card
  state.symptomDay = today;
  const entry = state.symptoms.find(e => e.date === today) ?? null;

  const card = document.createElement('div');
  card.className = 'symptom-card';

  if (entry && !state.symptomEditing) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sym-summary';
    btn.dataset.action = 'edit';
    btn.setAttribute('aria-label', `Heutiger Symptom-Eintrag: ${SYMPTOM_LABELS_DE[entry.severity]}. Ändern`);
    btn.innerHTML = `
      <span class="sym-dot s-${entry.severity}" aria-hidden="true"></span>
      <span>Heute: <strong>${SYMPTOM_LABELS_DE[entry.severity]}</strong></span>
      <span class="sym-summary-note"></span>
      <span class="sym-edit">Ändern</span>`;
    btn.querySelector('.sym-summary-note').textContent = entry.note;
    const title = document.createElement('h2');
    title.className = 'symptom-title';
    title.textContent = 'Dein Tagebuch';
    card.append(title, btn);
    section.replaceChildren(card);
    return;
  }

  card.innerHTML = `
    <h2 class="symptom-title" id="symptomQuestion">Wie fühlst du dich heute?</h2>
    <div class="sym-options" role="group" aria-labelledby="symptomQuestion">
      ${SYMPTOM_LEVELS.map(s => `
        <button type="button" class="sym-opt" data-severity="${s}" aria-pressed="${entry?.severity === s}">
          <span class="sym-dot s-${s}" aria-hidden="true"></span>${SYMPTOM_LABELS_DE[s]}
        </button>`).join('')}
    </div>
    <input type="text" class="sym-note" maxlength="${SYMPTOM_NOTE_MAX}"
           placeholder="Notiz (optional)" aria-label="Notiz zu deinen Symptomen (optional)">
    <div class="sym-foot">
      <span>Tippe auf eine Stufe zum Speichern. Bleibt nur auf diesem Gerät.</span>
    </div>`;
  card.querySelector('.sym-note').value = entry?.note ?? '';
  if (entry) {
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'trend-clear';
    cancel.dataset.action = 'cancel';
    cancel.textContent = 'Abbrechen';
    card.querySelector('.sym-foot').appendChild(cancel);
  }
  section.replaceChildren(card);
}

export function saveTodaySymptom(severity, onChange) {
  const today = localDateStr();
  const note = document.querySelector('#symptomSection .sym-note')?.value ?? '';
  state.symptoms = upsertSymptomEntry(state.symptoms, { date: today, severity, note }, today);
  const persisted = saveSymptoms();
  state.symptomEditing = false;
  renderSymptomSection();
  onChange();
  document.querySelector('#symptomSection .sym-summary')?.focus();
  announce(`Symptome für heute gespeichert: ${SYMPTOM_LABELS_DE[severity]}`
    + (persisted ? '' : '. Hinweis: Speichern auf diesem Gerät nicht möglich, Eintrag gilt nur bis zum Schließen.'));
}
