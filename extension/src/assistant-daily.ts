import { node } from './module-views';
import { button, details, timestamp, type AssistantAction } from './assistant-controls';
import { describeProposal, fromWallMinute, ruleLabels, wallMinute, type DailyRow, type DailyRule, type DailyView } from '../../shared/assistant-daily';
import type { AssistantWorkspace } from '../../shared/assistant';
import type { AssistantChatView } from '../../shared/assistant-chat';

const headings: Record<DailyRow['kind'], string> = {
  reply: 'Mejl att besvara',
  case: 'Ärenden med nära eller passerad tidsfrist',
  commitment: 'Åtaganden',
  waiting: 'Väntar på andra',
  meeting: 'Möten att förbereda',
  watch: 'Bevakningar med resultat',
  failed: 'Arbetsflöden som behöver hjälp',
  run: 'Uppdrag som behöver hjälp',
  action: 'Andra uppgifter',
};

function field(label: string, input: HTMLElement) {
  const wrap = node('label', label);
  wrap.append(input);
  return wrap;
}

function control(type: string, value = '') {
  const input = node('input');
  input.type = type;
  input.value = value;
  return input;
}

function select(options: [string, string][], value?: string) {
  const box = node('select');
  for (const [id, label] of options) box.append(new Option(label, id));
  if (value) box.value = value;
  return box;
}
const card = () => node('div', '', 'daily-card');
function actionBar(...children: HTMLElement[]) {
  const bar = node('div', '', 'assistant-actions');
  bar.append(...children);
  return bar;
}
const small = (text: string) => node('p', text, 'muted');
async function notifications() {
  if (typeof chrome !== 'undefined' && chrome.permissions && !await chrome.permissions.contains({ permissions: ['notifications'] }))
    await chrome.permissions.request({ permissions: ['notifications'] }).catch(() => false);
}

export class DailyPanel {
  readonly element = node('section', '', 'assistant-view assistant-daily');
  private lastKey = '';
  private since = 0;
  private first = true;
  private all = false;
  private readonly storageKey: string;
  private current?: AssistantWorkspace;
  private chat?: AssistantChatView;
  constructor(private act: AssistantAction, namespace: string, private open: (kind: DailyRow['kind'], id: string) => void) {
    this.storageKey = 'tabai-assistant-view:' + namespace + ':opened';
    this.element.setAttribute('aria-label', 'Sedan sist');
  }
  update(workspace: AssistantWorkspace, chat?: AssistantChatView) {
    this.current = workspace;
    this.chat = chat;
    if (!workspace.daily) return false;
    const initial = this.first;
    if (initial) {
      this.first = false;
      try {
        const opened = Date.now();
        const previous = Number(localStorage.getItem(this.storageKey));
        this.since = Number.isSafeInteger(previous) && previous > 0 && previous <= opened ? previous : 0;
        localStorage.setItem(this.storageKey, String(opened));
      } catch {
        this.since = 0;
      }
    }
    const key = JSON.stringify([
      workspace.daily,
      workspace.current?.status,
      workspace.history.map(run => run.id),
      workspace.settings.accounts,
      workspace.settings.timezone,
      chat?.watches?.map(watch => [watch.id, watch.title]),
    ]);
    if (this.lastKey !== key) {
      this.lastKey = key;
      this.render();
    }
    return initial && (!!workspace.daily.proposal || workspace.daily.suggestions.length > 0 || workspace.daily.rows.some(r => this.isNew(r) || r.urgent));
  }
  private isNew(row: DailyRow) { return Date.parse(row.at) > this.since; }
  private save(action: string, input: Record<string, string> = {}) { return this.act('correct', { action: 'daily-' + action, ...input }); }
  private render() {
    const workspace = this.current!;
    const view = workspace.daily!;
    const zone = workspace.settings.timezone;
    const hour = Number(wallMinute(new Date(), zone).slice(11, 13));
    const mode = view.modes.find(mode => mode.name === view.mode);
    const rows = view.rows.filter(row =>
      (!mode?.accountId || !row.accountId || row.accountId === mode.accountId) &&
      (!mode?.urgent || row.urgent) &&
      (mode?.watches !== false || row.kind !== 'watch'),
    );
    const freshCount = rows.filter(row => this.isNew(row)).length;
    const visible = this.all ? rows : rows.filter(row => this.isNew(row) || row.urgent);

    const header = this.header(view, zone, hour, freshCount, visible[0]);
    const list = this.list(view, visible, rows.length);
    const proposals = this.proposals(workspace, view, zone);
    const report = this.weeklyReport(view, zone);
    const style = this.writingStyle(view);
    const schedule = this.schedule();
    const retention = this.retention(view, zone);
    const metrics = this.metrics(workspace, zone);

    const open = new Set([...this.element.querySelectorAll<HTMLDetailsElement>('details[open]')].map(detail => detail.dataset.keep));
    this.element.replaceChildren(
      header, list, proposals, report, schedule, this.rules(view), this.modes(workspace, view), style, metrics, retention,
    );
    this.element.querySelectorAll('details').forEach(detail => {
      if (open.has(detail.dataset.keep)) detail.open = true;
    });
  }

  private header(view: DailyView, zone: string, hour: number, freshCount: number, lead?: DailyRow) {
    const header = node('header');
    header.append(node('h3', hour < 10 ? 'God morgon!' : hour < 18 ? 'God dag!' : 'God kväll!'));
    const since = small(this.since ? freshCount + ' nya eller ändrade sedan ' : 'Första överblicken · visar sparat underlag.');
    if (this.since) since.append(timestamp(new Date(this.since).toISOString(), zone));
    header.append(since);
    if (view.warning) header.append(node('p', view.warning, 'notice'));
    if (view.modes.length) {
      const modes = select([['', 'Alla uppgifter'], ...view.modes.map(m => [m.name, m.name] as [string, string])], view.mode);
      modes.onchange = () => void this.save('select', { id: modes.value });
      header.append(field('Arbetsläge', modes));
    }
    if (lead) {
      const main = card();
      main.classList.add('daily-lead');
      main.append(node('strong', 'Dagens viktigaste uppgift'), this.rowLink(lead, view));
      if (lead.detail) main.append(node('p', lead.detail));
      header.append(main);
    }
    if (view.proposal) {
      const proposal = JSON.stringify(view.proposal);
      const box = card();
      box.append(
        node('strong', 'Granska förslag'),
        node('p', describeProposal(view.proposal)),
        small('Gäller i ' + zone + '. En regel av samma typ ersätts. Uppdragsrutiner använder din valda modell.'),
        actionBar(
          button('Bekräfta', async () => {
            await notifications();
            await this.save('confirm', { proposal });
          }, 'primary'),
          button('Avvisa', () => void this.save('cancel', { proposal })),
        ),
      );
      header.append(box);
    }
    return header;
  }

  private list(view: DailyView, visible: DailyRow[], rowCount: number) {
    const list = node('div', '', 'daily-list');
    for (const kind of Object.keys(headings) as DailyRow['kind'][]) {
      const group = visible.filter(r => r.kind === kind);
      if (!group.length) continue;
      const section = details(group.length + ' · ' + headings[kind], 'daily-' + kind);
      for (const row of group) {
        const entry = card();
        entry.append(this.rowLink(row, view));
        if (row.detail) entry.append(node('p', row.detail));
        if (kind === 'waiting' && row.detail) {
          entry.append(button('Kopiera uppföljningsförslag', async () => {
            try {
              await navigator.clipboard.writeText(row.detail!);
              entry.append(small('Kopierat. Granska texten före utskick.'));
            } catch {
              entry.append(small('Markera och kopiera förslaget manuellt.'));
            }
          }));
        }
        if (kind === 'commitment' || kind === 'failed') entry.append(button('Markera klar', () => void this.save('hide', { id: row.id })));
        section.append(entry);
      }
      list.append(section);
    }
    if (!visible.length) list.append(small('Inget nytt i den här vyn.'));
    if (rowCount !== visible.length || this.all) {
      list.append(button(this.all ? 'Visa nytt och prioriterat' : 'Visa alla (' + rowCount + ')', () => {
        this.all = !this.all;
        this.render();
      }, 'quiet'));
    }
    return list;
  }

  private proposals(workspace: AssistantWorkspace, view: DailyView, zone: string) {
    const proposals = node('div');
    if (view.suggestions.length) proposals.append(node('h3', 'Föreslagna åtaganden'));
    for (const suggestion of view.suggestions) {
      const box = card();
      const owner = control('text', suggestion.owner);
      const time = control('datetime-local', suggestion.due ? wallMinute(new Date(suggestion.due), zone) : '');
      owner.maxLength = 120;
      owner.required = true;
      time.required = true;
      const { id, itemId } = suggestion;
      box.append(node('p', suggestion.title), button('Öppna originalmejl', () => void this.act('open', { itemId }), 'quiet'),
        field('Ansvarig', owner), field('Påminn senast · ' + zone, time), small('Kontrollera avsändare och datum. Relativa tider räknas från första observationen.'),
        actionBar(button('Godkänn', async () => {
          const due = fromWallMinute(time.value, zone);
          time.setCustomValidity(!due || Date.parse(due) <= Date.now() ? 'Välj en giltig framtida tid.' : '');
          if (!owner.reportValidity() || !time.reportValidity() || !due) return;
          await notifications();
          await this.save('accept', { id, owner: owner.value, due });
        }, 'primary'), button('Avvisa', () => void this.save('hide', { id }))));
      proposals.append(box);
    }
    for (const link of view.links) {
      const box = card();
      box.append(node('strong', link.title));
      for (const id of link.itemIds) {
        const item = (workspace.mailRows ?? workspace.items).find(i => i.id === id);
        box.append(button((item?.sender || 'Mejl') + ' · ' + (item?.title || 'Visa underlag'), () => this.open('reply', id), 'quiet'));
      }
      box.append(actionBar(button(link.caseId ? 'Koppla till ärendet' : 'Skapa ärende med mejlen', () => void this.save('link', { id: link.id })), button('Avvisa', () => void this.save('hide', { id: link.id }))));
      proposals.append(box);
    }
    return proposals;
  }

  private weeklyReport(view: DailyView, zone: string) {
    const report = details('Veckorapport', 'daily-week');
    report.append(node('p', view.reportText));
    if (view.weekly) report.append(small(describeProposal({ schedule: view.weekly })), button('Avsluta schemat', () => void this.save('unsubscribe')));
    if (view.report) report.append(node('strong', 'Senast sparad'), timestamp(view.report.at, zone), node('p', view.report.text));
    return report;
  }

  private writingStyle(view: DailyView) {
    const style = details('Inlärd skrivstil (' + view.styles.length + ')', 'daily-style');
    style.append(small('Endast mönster från redigeringar du godkänt i Mejl används i kommande uppdrag.'));
    for (const id of view.styles) style.append(actionBar(node('span', id), button('Radera', () => void this.save('forget', { id }))));
    if (view.styles.length) style.append(button('Radera allt inlärt', () => void this.save('forget')));
    return style;
  }

  private schedule() {
    const schedule = details('Schemalägg med egna ord', 'daily-schedule');
    const text = control('text');
    text.placeholder = 'Veckorapport varje fredag kl 15';
    schedule.append(field('Beskriv rutin och tid', text), small('Prova ”Kontrollera mejlen varje vardag kl 08” eller ”Veckorapport varje fredag kl 15”. Du kan också skriva i chatten.'),
      button('Visa förslag', () => void this.save('propose', { text: text.value })));
    return schedule;
  }

  private retention(view: DailyView, zone: string) {
    const retention = details('Automatisk datarensning', 'daily-retention');
    const days = control('number', view.retentionDays?.toString() ?? '');
    days.min = '1';
    days.max = '3650';
    days.required = true;
    retention.append(small('Avstängt från början. En gång per dygn raderas äldre avslutade uppdrag, granskningar och inaktiva samtal med bilagor. Pågående arbete, fästa samtal, ärenden, mejl och bibliotek sparas.'),
      field('Antal dagar att spara', days), button('Aktivera rensning', () => {
        if (days.reportValidity() && confirm('Ta automatiskt bort avslutad historik och inaktiva samtal med bilagor efter ' + days.value + ' dagar?')) void this.save('retention', { days: days.value });
      }));
    if (view.retentionDays) retention.append(button('Stäng av rensning', () => void this.save('retention', { days: '' })));
    if (view.lastCleanup) retention.append(small(view.cleanupError ? 'Rensningen blev ofullständig. Nästa försök görs automatiskt.' : 'Senaste rensning'), timestamp(view.lastCleanup, zone));
    return retention;
  }

  private metrics(workspace: AssistantWorkspace, zone: string) {
    const metrics = details('Uppdragens resultat och kostnad', 'daily-metrics');
    const period = select([['7', 'Senaste veckan'], ['30', 'Senaste 30 dagarna'], ['3650', 'All sparad uppdragshistorik']]);
    const results = node('div');
    const showResults = () => {
      const runs = [...(workspace.current ? [workspace.current] : []), ...workspace.history]
        .filter(run => !['waiting', 'running'].includes(run.status) && (period.value === '3650' || Date.parse(run.updatedAt) >= Date.now() - Number(period.value) * 86400000));
      results.replaceChildren(small('Baserat på sparade uppdrag. Slutfört kräver att alla berörda konton kontrollerades.'));
      for (const model of new Set(runs.map(r => r.model))) {
        const batch = runs.filter(r => r.model === model);
        const done = batch.filter(r => r.status === 'review' && r.coverage.every(c => c.status === 'checked')).length;
        const seconds = Math.round(batch.reduce((sum, r) => sum + Math.max(0, Date.parse(r.updatedAt) - Date.parse(r.startedAt)), 0) / 1000);
        const priced = batch.filter(r => r.usage?.costEur !== undefined);
        const cost = priced.reduce((sum, r) => sum + r.usage!.costEur!, 0);
        results.append(node('strong', model || 'Okänd modell'), small(done + ' av ' + batch.length + ' slutförda · ' + seconds + ' s totalt · ' + (priced.length ? cost.toFixed(4) + ' € för ' + priced.length + ' prissatta' : 'pris saknas')));
      }
      for (const run of runs) results.append(timestamp(run.updatedAt, zone), node('p', run.label + ' · ' + run.status + ' · ' + Math.max(0, Date.parse(run.updatedAt) - Date.parse(run.startedAt)) + ' ms' + (run.usage?.costEur !== undefined ? ' · ' + run.usage.costEur.toFixed(4) + ' €' : '')));
      if (!runs.length) results.append(small('Inga avslutade uppdrag under perioden.'));
    };
    period.onchange = showResults;
    showResults();
    metrics.append(field('Period', period), results);
    return metrics;
  }

  private rowLink(row: DailyRow, view: DailyView) {
    if (row.kind === 'commitment') {
      const itemId = view.commitments.find(p => p.id === row.id)!.itemId;
      return button(row.title + (row.due ? ' · ' + row.due : ''), () => void this.act('open', { itemId }), 'daily-link quiet');
    }
    const id = row.id;
    return button(row.title + (row.due ? ' · ' + row.due : ''), () => this.open(row.kind, id), 'daily-link quiet');
  }
  private rules(view: DailyView) {
    const box = details('Automatiseringsregler', 'daily-rules');
    box.append(small('En regel per händelse. Förslag baseras på sparade resultat. Inga mejl skickas automatiskt av reglerna.'));
    const save = (value: DailyRule) => this.save('rule', { rule: JSON.stringify(value) });
    for (const r of view.rules) {
      const item = card();
      item.append(node('strong', describeProposal({ rule: r })), actionBar(button(r.enabled ? 'Pausa' : 'Aktivera', () => void save({ ...r, enabled: !r.enabled })), button('Ta bort', () => void this.save('remove-rule', { id: r.kind }))));
      box.append(item);
    }
    const choice = select(Object.entries(ruleLabels));
    const limit = control('number');
    const watch = select([['', 'Alla priser i kronor'], ...(this.chat?.watches ?? []).map(w => [w.id, w.title] as [string, string])]);
    const limitLabel = field('', limit);
    const watchLabel = field('Bevakning', watch);
    const sync = () => {
      const kind = choice.value;
      const rule = view.rules.find(rule => rule.kind === kind);
      watchLabel.hidden = kind !== 'price';
      watch.value = rule?.watchId ?? '';
      limitLabel.hidden = !['waiting', 'price', 'meeting'].includes(kind);
      limitLabel.replaceChildren(kind === 'waiting' ? 'Dagar sedan första observation' : kind === 'price' ? 'Belopp i kr' : 'Minuter före mötet', limit);
      limit.step = kind === 'price' ? '0.01' : '1';
      limit.min = limit.step;
      limit.required = true;
      limit.max = kind === 'waiting' ? '365' : kind === 'meeting' ? '1440' : '1000000000000';
      limit.value = String(rule?.limit ?? (kind === 'waiting' ? 7 : kind === 'price' ? 5000 : 30));
    };
    sync();
    choice.onchange = sync;
    box.append(field('Händelse och åtgärd', choice), watchLabel, limitLabel, button('Spara och aktivera', async () => {
      if (!limitLabel.hidden && !limit.reportValidity()) return;
      const rule: DailyRule = {
        kind: choice.value as DailyRule['kind'],
        enabled: true,
        limit: limitLabel.hidden ? undefined : Number(limit.value),
        watchId: watchLabel.hidden || !watch.value ? undefined : watch.value,
      };
      await notifications();
      await save(rule);
    }));
    return box;
  }
  private modes(workspace: AssistantWorkspace, view: DailyView) {
    const box = details('Personliga arbetslägen', 'daily-modes');
    const name = control('text', view.mode);
    const active = view.modes.find(mode => mode.name === view.mode);
    const accounts = select([['', 'Alla konton'], ...workspace.settings.accounts.map(a => [a.id, a.label] as [string, string])], active?.accountId);
    name.maxLength = 120;
    name.required = true;
    const urgent = control('checkbox');
    const watches = control('checkbox');
    urgent.checked = !!active?.urgent;
    watches.checked = active?.watches !== false;
    box.append(small('Filtrerar överblicken. Regler och påminnelser fortsätter köras.'), field('Namn', name), field('Mejlkonto', accounts), field('Endast prioriterat', urgent), field('Visa bevakningar', watches),
      button('Spara och använd', () => {
        if (!name.reportValidity()) return;
        const mode = JSON.stringify({
          name: name.value,
          accountId: accounts.value || undefined,
          urgent: urgent.checked,
          watches: watches.checked,
        });
        void this.save('mode', { mode });
      }));
    if (active) box.append(button('Radera aktivt läge', () => void this.save('remove-mode', { id: active.name })));
    return box;
  }
}
