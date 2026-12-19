import { node } from './module-views';
import { button, details, timestamp } from './assistant-controls';
import { assistantWatchHistory, type AssistantWatchHistoryEntry, type AssistantWatchSelection, type AssistantWatchView } from '../../shared/assistant-services';

const amount = new Intl.NumberFormat('sv-SE', { maximumSignificantDigits: 12 });
const label = (entry: AssistantWatchHistoryEntry) => entry.status === 'failed' ? 'Kunde inte köras' : entry.changed ? 'Träff' : 'Ingen träff';
const reading = (entry: AssistantWatchHistoryEntry) => entry.observed || (entry.value ? `${amount.format(entry.value.amount)} ${entry.value.unit}` : entry.summary);

/** Highlight the changed range. All content is untrusted text, including the two highlighted spans. */
export function watchDifference(entry: AssistantWatchHistoryEntry, previous?: AssistantWatchHistoryEntry, selection?: AssistantWatchSelection) {
  const block = node('div', '', 'watch-difference');
  if (entry.status !== 'ok') return block;
  const before = previous ? reading(previous) : selection?.text, after = reading(entry);
  if (!before) return block;
  const left = Array.from(before), right = Array.from(after);
  let start = 0, end = 0;
  while (start < Math.min(left.length, right.length) && left[start] === right[start]) start++;
  while (end < Math.min(left.length, right.length) - start && left.at(-end - 1) === right.at(-end - 1)) end++;
  for (const [heading, text, tag] of [['Före', left, 'del'], ['Nu', right, 'ins']] as const) {
    const row = node('p'), content = node('span'), middle = text.slice(start, text.length - end).join('');
    content.append(text.slice(0, start).join(''));
    if (middle) content.append(node(tag, middle));
    if (end) content.append(text.slice(-end).join(''));
    row.append(node('strong', heading), content); block.append(row);
  }
  return block;
}

type Row = { watch: AssistantWatchView; entry: AssistantWatchHistoryEntry; previous?: AssistantWatchHistoryEntry };
function chart(rows: Row[], timezone: string) {
  const first = rows[0], unit = first.entry.value?.unit;
  const root = node('figure', '', 'watch-chart'), caption = node('figcaption', `${first.watch.title} · ${unit ?? 'Resultat'}`);
  const area = node('div', '', 'watch-chart-area'), answer = node('p', '', 'watch-chart-point');
  answer.setAttribute('role', 'status');
  // Ordinal time axis. Each watch and each unit gets its own scale.
  const numbers = rows.map(({ entry }) => entry.value?.amount ?? (entry.status === 'failed' ? -1 : entry.changed ? 1 : 0));
  const min = Math.min(...numbers), max = Math.max(...numbers);
  const points = numbers.map((n, i) => ({
    x: rows.length < 2 ? 50 : 5 + i * 90 / (rows.length - 1),
    y: max === min ? 50 : 85 - 70 * ((n - min) / (max - min)),
  }));
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), line = document.createElementNS(ns, 'polyline');
  svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('aria-hidden', 'true');
  line.setAttribute('points', points.map(point => `${point.x},${point.y}`).join(' '));
  line.setAttribute('vector-effect', 'non-scaling-stroke'); svg.append(line); area.append(svg);
  const controls = rows.map(({ entry }, index) => {
    const value = entry.value ? `${amount.format(entry.value.amount)} ${entry.value.unit} · ` : '';
    const description = `${timestamp(entry.at, timezone).textContent} · ${value}${label(entry)}`;
    const choose = () => {
      for (const control of controls) control.setAttribute('aria-pressed', String(control === dot));
      answer.replaceChildren(node('strong', description), node('span', entry.summary));
    };
    const dot = button('', choose, 'watch-chart-dot');
    dot.onfocus = dot.onpointerenter = choose;
    dot.style.left = `${points[index].x}%`; dot.style.top = `${points[index].y}%`;
    dot.setAttribute('aria-label', description); dot.title = description; area.append(dot);
    return dot;
  });
  const ends = node('div', '', 'watch-chart-axis muted');
  ends.append(timestamp(first.entry.at, timezone));
  if (rows.length > 1) ends.append(timestamp(rows.at(-1)!.entry.at, timezone));
  root.append(caption, area, ends, answer);
  controls.at(-1)!.click();
  return root;
}

/** All retained results, including unsuccessful runs. Keep filters and focused controls across panel polls. */
export class AssistantWatchHistory {
  readonly element = details('Samlad historik', 'watch-timeline');
  private which = node('select');
  private status = node('select');
  private since = node('select');
  private result = node('div', '', 'watch-history-content');
  private timezone = '';
  private rows: Row[] = [];
  private key = '';
  constructor() {
    this.element.classList.add('watch-timeline');
    const filters = node('div', '', 'watch-fields');
    for (const [title, name, input] of [['Bevakning', 'watch-filter', this.which], ['Utfall', 'watch-status', this.status], ['Period', 'watch-period', this.since]] as const) {
      const field = node('label', '', 'field'); field.append(node('span', title), input); filters.append(field);
      input.name = name; input.onchange = () => this.render();
    }
    this.status.append(new Option('Alla resultat', ''), new Option('Träffar', 'changed'), new Option('Utan träff', 'same'), new Option('Misslyckade', 'failed'));
    this.since.append(new Option('Hela historiken', ''), new Option('Senaste dygnet', '1'), new Option('Senaste veckan', '7'), new Option('Senaste 30 dagarna', '30'));
    this.element.append(filters, this.result);
    this.element.ontoggle = () => { if (this.element.open) this.render(); };
  }
  update(watches: AssistantWatchView[], timezone: string) {
    const key = JSON.stringify([timezone, watches.map(watch => [watch.id, watch.title, watch.history, watch.lastResult, watch.selection])]);
    if (this.key === key) return;
    this.key = key; this.timezone = timezone;
    const selected = this.which.value;
    this.which.replaceChildren(new Option('Alla bevakningar', ''), ...watches.map(watch => new Option(watch.title, watch.id)));
    if (watches.some(watch => watch.id === selected)) this.which.value = selected;
    this.rows = watches.flatMap(watch => {
      let previous: AssistantWatchHistoryEntry | undefined;
      return assistantWatchHistory(watch).map(entry => {
        const row = { watch, entry, previous };
        if (entry.status === 'ok') previous = entry;
        return row;
      });
    }).sort((a, b) => Date.parse(a.entry.at) - Date.parse(b.entry.at));
    if (this.element.open) this.render();
  }
  open(watchId?: string) {
    this.which.value = watchId ?? '';
    this.since.value = this.status.value = '';
    this.element.open = true; this.render();
    this.element.scrollIntoView({ block: 'start' }); this.which.focus({ preventScroll: true });
  }
  private render() {
    const from = this.since.value ? Date.now() - Number(this.since.value) * 86_400_000 : -Infinity;
    const rows = this.rows.filter(({ watch, entry }) => (!this.which.value || this.which.value === watch.id)
      && Date.parse(entry.at) >= from && (!this.status.value || (entry.status === 'failed' ? 'failed' : entry.changed ? 'changed' : 'same') === this.status.value));
    const count = node('p', rows.length ? `${rows.length} resultat · Välj en punkt för att se avläsningen.` : 'Inga resultat matchar filtren.', 'muted');
    count.setAttribute('role', 'status'); this.result.replaceChildren(count);
    const groups = new Map<string, Row[]>();
    for (const row of rows) {
      const key = JSON.stringify([row.watch.id, row.entry.value?.unit]);
      const group = groups.get(key) ?? [];
      group.push(row); groups.set(key, group);
    }
    for (const group of groups.values()) this.result.append(chart(group, this.timezone));
    const list = node('ol', '', 'assistant-watch-history-list');
    for (const { watch, entry, previous } of rows.reverse()) {
      const item = node('li', '', `assistant-watch-history-entry assistant-watch-${entry.status === 'failed' ? 'failed' : entry.changed ? 'changed' : 'unchanged'}`);
      const when = node('p', `${label(entry)} · `, 'muted'); when.append(timestamp(entry.at, this.timezone));
      item.append(node('strong', watch.title), when, node('p', entry.summary, 'module-summary'));
      if (entry.value) item.append(node('p', `${amount.format(entry.value.amount)} ${entry.value.unit}`));
      item.append(watchDifference(entry, previous, watch.selection)); list.append(item);
    }
    this.result.append(list);
  }
}
