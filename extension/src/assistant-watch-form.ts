import { node } from './module-views';
import { button, sourceLink, type AssistantAction } from './assistant-controls';
import { assistantChatModelLabel, assistantWatchDefaultModel, type AssistantChatView } from '../../shared/assistant-chat';
import { assistantRoutineDays, assistantRoutineRunsPerDay, assistantScheduleCapacityWarning, assistantWatchCadenceSchema, assistantWatchFrequency, assistantWatchRunsPerDay, assistantWatchTimes, type AssistantWatchCadence, type AssistantWatchSelection } from '../../shared/assistant-services';
import { assistantWatchCondition, assistantWatchNumber, assistantWatchPage, assistantWatchWords } from '../../shared/assistant-watch-selection';
import { assistantReadPage, type AssistantActivePage } from './assistant-page-share';

export function watchField(title: string, input: HTMLInputElement | HTMLSelectElement) {
  const field = node('label', '', 'field'); field.append(node('span', title), input); return field;
}

export function watchTime(name: string, value: string) {
  const input = node('input'); input.type = 'time'; input.name = name; input.value = value; return input;
}

export function watchScheduleEditor(cadence: AssistantWatchCadence) {
  const element = node('div', '', 'watch-schedule'), mode = node('select'), dates = node('div', '', 'watch-dates');
  mode.name = 'watch-cadence'; mode.append(new Option('Veckodagar och tider', 'time'));
  for (const hours of [1, 3, 6, 12]) mode.append(new Option(hours === 1 ? 'Varje timme' : `Var ${hours}:e timme`, String(hours)));
  mode.value = 'hours' in cadence ? String(cadence.hours) : 'time';
  const days = node('fieldset'), toggles = node('div', '', 'assistant-routine-day-toggles');
  const chosen = 'time' in cadence ? assistantRoutineDays(cadence) : [1, 2, 3, 4, 5, 6, 7];
  const inputs = ['Måndag', 'Tisdag', 'Onsdag', 'Torsdag', 'Fredag', 'Lördag', 'Söndag'].map((day, index) => {
    const input = node('input'), label = node('label', '', 'assistant-routine-day');
    input.type = 'checkbox'; input.name = 'watch-day'; input.value = String(index + 1); input.checked = chosen.includes(index + 1);
    input.setAttribute('aria-label', day); label.append(input, node('span', day.slice(0, 3))); toggles.append(label); return input;
  });
  const times = node('div', '', 'watch-times'), add = button('Lägg till tid', () => appendTime(''), 'quiet');
  const changed = () => element.dispatchEvent(new Event('input', { bubbles: true }));
  function appendTime(value: string) {
    if (times.children.length >= 24) return;
    const row = node('div', '', 'assistant-actions'), time = watchTime('watch-time', value);
    row.append(watchField('Klockslag', time));
    if (times.children.length) row.append(button('Ta bort tid', () => { row.remove(); add.hidden = false; changed(); }, 'quiet'));
    times.append(row); add.hidden = times.children.length >= 24;
    if (!value) { time.focus(); changed(); }
  }
  for (const time of 'time' in cadence ? assistantWatchTimes(cadence) : ['08:00']) appendTime(time);
  days.append(node('legend', 'Veckodagar'), toggles); dates.append(days, times, add);
  element.append(watchField('Schema', mode), dates);
  const refresh = () => { dates.hidden = mode.value !== 'time'; };
  mode.onchange = refresh; refresh();
  return {
    element,
    read(): AssistantWatchCadence {
      if (mode.value !== 'time') return assistantWatchCadenceSchema.parse({ hours: Number(mode.value) });
      const days = inputs.filter(input => input.checked).map(input => Number(input.value));
      if (!days.length) throw new Error('Välj minst en veckodag.');
      const values = [...times.querySelectorAll('input')].map(input => input.value).sort();
      if (values.some(value => !value)) throw new Error('Ange ett klockslag på varje rad.');
      if (new Set(values).size !== values.length) throw new Error('Varje klockslag får bara förekomma en gång.');
      const [time, ...additionalTimes] = values;
      return { time, ...(additionalTimes.length ? { additionalTimes } : {}), ...(days.length < 7 ? { days } : {}) };
    },
  };
}

export function watchRunNote(view: AssistantChatView | undefined, cadence: AssistantWatchCadence, cost: (model: string) => string, exclude?: string) {
  const model = view?.watchModel ?? assistantWatchDefaultModel;
  const active = (view?.watches ?? []).filter(watch => watch.enabled && watch.id !== exclude).map(watch => watch.runsPerDay);
  const routines = (view?.routines ?? []).filter(routine => routine.enabled).map(routine => assistantRoutineRunsPerDay(routine.schedule));
  const warning = assistantScheduleCapacityWarning([...active, assistantWatchRunsPerDay(cadence)], routines);
  return [assistantChatModelLabel(model), assistantWatchFrequency(cadence), cost(model), warning].filter(Boolean).join(' · ');
}

/** The local form persists across polls. Until a deliberate trial or approval, no selected text leaves the panel. */
export class AssistantWatchForm {
  readonly element = node('div', '', 'watch-draft');
  private sequence = 0;
  private refresh?: () => void;
  private view?: AssistantChatView;
  private webOff = true;
  constructor(private act: AssistantAction, private cost: (model: string) => string) {}
  update(view: AssistantChatView | undefined, webOff: boolean) {
    this.view = view; this.webOff = webOff; this.refresh?.();
  }
  async open(page: AssistantActivePage) {
    const sequence = ++this.sequence;
    this.refresh = undefined;
    this.element.replaceChildren(node('p', 'Läser markeringen…', 'muted'));
    try {
      const url = assistantWatchPage(page.address);
      const read = await assistantReadPage(page);
      if (sequence !== this.sequence) return;
      if (assistantWatchPage(read.url) !== url) throw new Error('Adressen ändrades. Markera texten på nytt.');
      const text = assistantWatchWords(read.selection);
      if (!text || read.editable || !assistantWatchWords(read.text).includes(text)) throw new Error('Markera synlig text utanför redigerbara fält och försök igen.');
      if (text.length > 240) throw new Error('Markera högst 240 tecken för att bevaka en specifik uppgift.');
      this.render(url, text, page.label);
    } catch (error) {
      if (sequence === this.sequence) this.element.replaceChildren(node('p', error instanceof Error ? error.message : 'Markeringen kunde inte läsas.', 'module-error'), button('Stäng', () => this.close()));
    }
  }
  private close() { ++this.sequence; this.refresh = undefined; this.element.replaceChildren(); }
  private render(url: string, text: string, label: string) {
    const form = node('div', '', 'watch-editor'), title = node('input'), kind = node('select'), number = assistantWatchNumber(text);
    const unit = node('input'), stock = node('select'), direction = node('select'), limit = node('input');
    const schedule = watchScheduleEditor({ time: '08:00' }), note = node('p', '', 'muted'), condition = node('p'), warning = node('p', '', 'module-error');
    title.name = 'watch-title'; title.maxLength = 120; title.value = label.slice(0, 120);
    kind.name = 'watch-kind';
    kind.append(new Option('Prisfall', 'price'), new Option('Tillbaka i lager', 'stock'), new Option('Ändrad text', 'text'), new Option('Passerat gränsvärde', 'threshold'));
    kind.value = number && /^(kr|SEK|EUR|€|USD|[$£])$/i.test(number.unit) ? 'price' : /slut i lager|ej i lager|out of stock|slutsåld/i.test(text) ? 'stock' : 'text';
    stock.name = 'watch-stock'; stock.append(new Option('Slut i lager', 'out'), new Option('I lager', 'in'));
    if (/^(i lager|in stock|finns i lager)/i.test(text)) stock.value = 'in';
    unit.name = 'watch-unit'; unit.value = number?.unit ?? ''; unit.maxLength = 30;
    direction.name = 'watch-direction'; direction.append(new Option('Under', 'below'), new Option('Över', 'above'));
    limit.name = 'watch-threshold'; limit.inputMode = 'decimal'; limit.placeholder = 'Till exempel 399,50';
    const stockField = watchField('Lagerstatus nu', stock), unitField = watchField('Enhet', unit), threshold = node('div', '', 'watch-fields');
    threshold.append(watchField('Riktning', direction), watchField('Gränsvärde', limit));
    function selection(): AssistantWatchSelection {
      if (kind.value === 'text') return { kind: 'text', text };
      if (kind.value === 'stock') return { kind: 'stock', text, inStock: stock.value === 'in' };
      if (!number || (kind.value === 'price' && number.amount < 0)) throw new Error('Markera ett tydligt tal på sidan för att välja det här villkoret.');
      if (!unit.value.trim()) throw new Error('Ange enheten som värdet visas i.');
      const initial = { amount: number.amount, unit: unit.value.trim() };
      if (kind.value === 'price') return { kind: 'price', text, initial };
      const threshold = Number(limit.value.trim().replace(',', '.'));
      if (!/^[+-]?\d+(?:[.,]\d+)?$/.test(limit.value.trim()) || !Number.isFinite(threshold)) throw new Error('Ange ett gränsvärde som ett tal.');
      return { kind: 'threshold', text, initial, direction: direction.value === 'above' ? 'above' : 'below', threshold };
    }
    const read = () => {
      if (!title.value.trim()) throw new Error('Ge bevakningen ett namn.');
      return { title: title.value.trim(), url, selection: selection(), cadence: schedule.read() };
    };
    let saving = false;
    const send = async (test: boolean) => {
      if (saving || this.webOff || !this.view) return;
      const model = this.view.watchModel ?? assistantWatchDefaultModel;
      let draft: string;
      try { draft = JSON.stringify(read()); } catch { this.refresh?.(); return; }
      saving = true; this.refresh?.();
      try {
        const ok = await this.act('correct', { action: test ? 'watch-trial' : 'watch-selection', draft, model });
        if (ok && !test && form.parentElement === this.element) this.close();
      } finally { saving = false; this.refresh?.(); }
    };
    const trial = button('Provkör', () => void send(true)), approve = button('Godkänn och aktivera', () => void send(false), 'primary');
    this.refresh = () => {
      threshold.hidden = kind.value !== 'threshold'; stockField.hidden = kind.value !== 'stock';
      unitField.hidden = !['threshold', 'price'].includes(kind.value);
      let invalid = false;
      try {
        const draft = read();
        condition.textContent = assistantWatchCondition(draft.selection);
        note.textContent = watchRunNote(this.view, draft.cadence, this.cost);
        warning.textContent = '';
      } catch (error) {
        invalid = true; warning.textContent = error instanceof Error ? error.message : 'Kontrollera uppgifterna.';
        note.textContent = condition.textContent = '';
      }
      const running = this.view?.watchTrial && !this.view.watchTrial.result;
      for (const control of [trial, approve]) {
        control.disabled = saving || invalid || this.webOff || !this.view || !!running;
        control.dataset.blocked = String(control.disabled);
      }
    };
    warning.setAttribute('role', 'status');
    const actions = node('div', '', 'assistant-actions'); actions.append(trial, approve, button('Avbryt', () => this.close()));
    form.append(node('h4', 'Bevaka med TabAI'), sourceLink(url, url), node('blockquote', text), watchField('Namn', title),
      watchField('Meddela mig vid', kind), stockField, unitField, threshold, condition, schedule.element, note,
      node('p', 'Vid provkörning eller godkännande får modellen markeringen och adressen. Provkör en gång utan att spara. Välj bara offentliga uppgifter.', 'muted'), warning, actions);
    form.oninput = form.onchange = this.refresh;
    this.element.replaceChildren(form); this.refresh(); title.focus();
  }
}
