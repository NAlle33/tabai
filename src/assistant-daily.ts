import { createHash } from 'node:crypto';
import type { AssistantWorkspace, AssistantItem } from '../shared/assistant';
import type { AssistantWatch } from '../shared/assistant-services';
import type { RunRecord } from '../shared/run-record';
import { type DailyView, type DailyRow, type DailyState, wallMinute, dailyModeSchema, dailyRuleSchema, dailyStateSchema } from '../shared/assistant-daily';
import { applyAssistantCaseOperation } from './assistant-cases';
import { dailyLanguage, suggestedDeadline, writingTraits } from './assistant-daily-language';

const key = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const dayMs = 86400000;
export const emptyDaily = (): DailyState => ({ rules:[], commitments:[], hidden:[], styles:[], modes:[], notified:[] });
const evidence = (item: AssistantItem) => item.sources.map(s=>s.quote).join('\n');
const subject = (text: string) => text.replace(/^(?:(?:sv|re|vb|fw|fwd)\s*:\s*)+/i,'').trim().toLocaleLowerCase('sv').replace(/\s+/g,' ');
const request = /(?:kan|skulle|vill) (?:du|ni)\s+(?:kunna )?\p{L}+/iu;
const pledge = /(?:^|[^\p{L}])(?:jag|vi)\s+(?:(?:ska|kommer att|lovar att)\s+(?!inte\b)\p{L}+|skickar|återkommer|levererar|ordnar|fixar|kontrollerar|bokar|tar fram|följer upp|hör av (?:mig|oss))/iu;

function propose(item: AssistantItem, zone: string) {
  const found = evidence(item).split(/(?<=[.!?])\s+(?=[A-ZÅÄÖ])|\n/u).find(s => (request.test(s) || pledge.test(s)) && !/\b(?:inte|redan)\b/i.test(s));
  if (!found) return;
  return { id:key(item.accountId,item.threadId,item.messageId,found), itemId:item.id, accountId:item.accountId, title:found.trim().slice(0,360),
    owner: (request.test(found) ? 'Jag' : item.sender || 'Kontrollera avsändaren').trim().slice(0,120) || 'Okänd',
    due:suggestedDeadline(found,item.deadline,item.firstSeenAt ?? item.updatedAt,zone) };
}
function related(workspace: AssistantWorkspace, items: AssistantItem[], invoices: boolean): DailyView['links'] {
  const cases = workspace.cases ?? [];
  const linked = new Set(cases.flatMap(c=>c.links.flatMap(l=>l.kind === 'item' ? [l.itemId] : [])));
  const groups = new Map<string,AssistantItem[]>();
  for (const item of items) {
    const topic = subject(item.title);
    const group = key(item.accountId,topic.length >= 5 ? topic : item.id);
    const groupItems = groups.get(group) ?? []; groupItems.push(item); groups.set(group,groupItems);
  }
  return [...groups.values()].flatMap(group=>{
    const candidates = group.filter(i=>!linked.has(i.id));
    if (!candidates.length) return [];
    const invoice = invoices && candidates.some(i=>/\b(?:faktura\w*|invoice)\b/i.test(i.title+' '+evidence(i)));
    if (!invoice && group.length < 2) return [];
    const existing = cases.filter(c=>c.status !== 'completed' && c.links.some(l=>l.kind==='item' && group.some(i=>i.id===l.itemId)));
    const target = existing.length === 1 ? existing[0] : undefined;
    if (!target && !invoice && candidates.length === 1) return [];
    const itemIds = candidates.map(i=>i.id);
    return [{id:key(candidates.map(i=>[i.id,i.revision]),target?.id,target?.revision),itemIds,caseId:target?.id,
      title:(target?.title ?? (invoice ? 'Faktura · ' : '') + candidates[0].title).slice(0,200)}];
  });
}
function weekly(workspace: AssistantWorkspace, rows: DailyRow[], now: Date) {
  const since = now.getTime()-7*dayMs;
  const recent = (at: string) => Date.parse(at) >= since;
  const done = workspace.items.filter(i=>recent(i.updatedAt) && ['resolved','sent','dismissed'].includes(i.status));
  const cases = (workspace.cases ?? []).filter(c=>c.status==='completed' && recent(c.updatedAt));
  const count = (kind: DailyRow['kind']) => rows.filter(r=>r.kind===kind).length;
  return ['Senaste sju dagarna i sparat underlag',
    done.length+' hanterade mejl, varav '+done.filter(i=>i.status==='sent').length+' skickade svar.',
    cases.length+' avslutade ärenden. '+rows.filter(r=>r.kind==='watch' && recent(r.at)).length+' bevakningar med träff.',
    'Kvar att följa upp', count('reply')+' svar, '+count('waiting')+' väntar på andra, '+count('commitment')+' åtaganden.',
    ...rows.filter(r=>r.urgent).slice(0,5).map(r=>'• '+r.title+(r.due ? ' · '+r.due : ''))].join('\n').slice(0,2000);
}
export function dailyView(workspace: AssistantWorkspace, data: DailyState, watches: AssistantWatch[], runs: RunRecord[], now: Date): DailyView {
  const {timezone: zone} = workspace.settings, current = now.getTime();
  const enabled = (kind: string) => data.rules.find(r=>r.kind===kind && r.enabled);
  const items = workspace.items.filter(i=>i.status==='open');
  const suggestions: DailyView['suggestions'] = [], rows: DailyRow[] = [];
  const meeting = enabled('meeting'), waiting = enabled('waiting'), price = enabled('price');
  for (const item of items) {
    const {id,accountId,updatedAt:at,deadline:due} = item;
    const promise = propose(item,zone);
    if (promise && !data.hidden.includes(promise.id) && !data.commitments.some(p=>p.id===promise.id)) suggestions.push(promise);
    if (item.kind==='information' && item.priority>1 && !item.question) continue;
    const kind = item.kind==='followup' ? 'waiting' : item.kind==='meeting' || item.kind==='reply' ? item.kind : 'action';
    const row: DailyRow = {kind,id,accountId,at,title:item.title.slice(0,200),urgent:item.priority===1,due};
    if (kind==='waiting' && waiting && current-Date.parse(item.firstSeenAt ?? at)>=waiting.limit!*dayMs) {
      row.detail = item.draft?.slice(0,600) || 'Hej!\n\nJag följer upp mejlet om ”'+row.title+'”. Har du haft möjlighet att titta på det?\n\nTack på förhand!';
      row.at=item.firstSeenAt ?? at; row.urgent=true; row.notice='waiting';
    }
    if (kind==='meeting' && meeting && due && /\d{1,2}:\d\d/.test(due)) {
      const start = suggestedDeadline('',due,item.firstSeenAt ?? at,zone);
      const left = start ? Date.parse(start)-current : -1;
      if (left>=0 && left<=meeting.limit!*60000) {
        const linked = items.filter(other=>other.id!==id && other.accountId===accountId && subject(other.title)===subject(item.title));
        row.detail = [item.summary,item.question || item.reason,...linked.map(i=>i.summary)].filter(Boolean).map(s=>s.slice(0,190)).join('\n').slice(0,600);
        row.at=item.firstSeenAt ?? at; row.urgent=true; row.notice='meeting';
      }
    }
    rows.push(row);
  }
  for (const c of workspace.cases ?? []) if (c.status!=='completed' && c.deadline && c.deadline <= wallMinute(new Date(current+2*dayMs),zone).slice(0,10))
    rows.push({kind:'case',id:c.id,at:c.updatedAt,title:c.title,urgent:true,due:c.deadline,detail:c.nextAction.slice(0,600)});
  for (const p of data.commitments) {
    const item = workspace.items.find(i=>i.id===p.itemId);
    rows.push({kind:'commitment',id:p.id,accountId:p.accountId ?? item?.accountId,title:p.title.slice(0,200),at:p.acceptedAt ?? item?.updatedAt ?? p.due!,
      urgent:!!p.due && Date.parse(p.due)<=current+dayMs,due:p.due?wallMinute(new Date(p.due),zone).replace('T',' '):undefined,detail:p.owner});
  }
  for (const watch of watches) {
    const last = watch.lastResult;
    if (!last) continue;
    const prices = (watch.history ?? []).filter(r=>r.status==='ok' && r.value && /^(kr|sek)$/i.test(r.value.unit) && r.at!==last.at);
    const crossing = price && (!price.watchId || price.watchId===watch.id) && last.status==='ok' && last.value &&
      /^(kr|sek)$/i.test(last.value.unit) && last.value.amount<price.limit! && (prices.at(-1)?.value?.amount ?? Infinity)>=price.limit!;
    const hit = crossing || last.changed || watch.pausedAfterFailures ? last : watch.history?.slice().reverse().find(r=>r.changed);
    if (hit) rows.push({kind:'watch',notice:crossing?'price':undefined,id:watch.id,title:watch.title,at:hit.at,urgent:!!crossing || !!watch.pausedAfterFailures,
      detail:crossing ? last.value!.amount+' kr · under '+price.limit+' kr' : hit.summary.slice(0,200)});
  }
  if (workspace.current && ['waiting','failed','paused'].includes(workspace.current.status)) {
    const run = workspace.current;
    rows.push({kind:'run',id:run.id,title:run.label,at:run.updatedAt,urgent:true,detail:run.message.slice(0,300)});
  }
  for (const run of runs.filter(r=>r.status==='failed').slice(0,20)) {
    const step = run.steps.find(s=>s.status==='failed');
    const advice = /click|form|read/i.test(step?.tool || '') ? 'Kontrollera att rätt sida är öppen och välj om kontrollen i receptet.' : 'Granska senaste lyckade steg och kontrollera utfallet innan du fortsätter.';
    const row: DailyRow = {kind:'failed',notice:enabled('failed')?'failed':undefined,id:run.runId,title:('Steg '+(run.failedStep ?? '?')+' · '+(step?.tool || 'Arbetsflöde')).slice(0,200),
      at:run.startedAt,urgent:true,detail:[step?.error?.slice(0,300),enabled('failed') && advice].filter(Boolean).join('\n')};
    if (!data.hidden.includes(row.id)) rows.push(row);
  }
  rows.sort((a,b)=>Number(b.urgent)-Number(a.urgent) || Number(!a.due)-Number(!b.due) || (a.due ?? '').localeCompare(b.due ?? '', 'sv', {numeric:true}) || b.at.localeCompare(a.at));
  const {hidden,notified,...settings} = data;
  const incomplete = workspace.current?.coverage.some(c=>c.status!=='checked');
  const warning = incomplete ? 'Senaste kontrollen är ofullständig. Uppgifter kan saknas.' : !Object.keys(workspace.lastChecks).length ? 'Ingen fullständig mejlkontroll är registrerad ännu.' : undefined;
  return {...settings,warning,rows,suggestions,links:related(workspace,items,!!enabled('invoice')).filter(l=>!hidden.includes(l.id)),reportText:weekly(workspace,rows,now)};
}

/** These actions can write local data only. No send, navigation, web or model capability is passed in. */
export function changeDaily(workspace: AssistantWorkspace, data: DailyState, view: DailyView, input: Record<string,string>, now: Date) {
  const { action,id } = input;
  const stale = () => new Error('Förslaget har ändrats. Läs det aktuella underlaget igen.');
  const setRule = (rule: DailyState['rules'][number]) => { data.rules = [...data.rules.filter(r=>r.kind!==rule.kind),rule]; };
  switch (action) {
    case 'daily-accept': {
      const proposed = view.suggestions.find(p=>p.id===id);
      if (!proposed) throw stale();
      if (!input.owner?.trim() || !input.due || !(Date.parse(input.due)>now.getTime())) throw new Error('Ange ansvarig och ett framtida klockslag.');
      data.commitments.push({...proposed,owner:input.owner.trim(),due:input.due,acceptedAt:now.toISOString()});
      break;
    }
    case 'daily-hide':
      if (!view.suggestions.some(p=>p.id===id) && !data.commitments.some(p=>p.id===id) && !view.links.some(l=>l.id===id) && !view.rows.some(r=>r.kind==='failed' && r.id===id)) throw stale();
      data.hidden = [id,...data.hidden].slice(0,500); data.commitments = data.commitments.filter(p=>p.id!==id); break;
    case 'daily-link': {
      const link = view.links.find(l=>l.id===id);
      if (!link) throw stale();
      const apply = (command: Record<string,string>) => {
        workspace.cases = applyAssistantCaseOperation(workspace.cases ?? [],workspace.items,command,now.toISOString());
      };
      if (!link.caseId) apply({action:'case-create',title:link.title});
      const caseId = link.caseId ?? workspace.cases!.at(-1)!.id;
      for (const itemId of link.itemIds) apply({action:'case-link',caseId,revision:String(workspace.cases!.find(c=>c.id===caseId)!.revision),link:JSON.stringify({kind:'item',itemId})});
      break;
    }
    case 'daily-learn': {
      const item = workspace.items.find(i=>i.id===input.itemId && i.revision===Number(input.revision));
      if (!item?.draftEdited || !item.originalDraft || !item.draft || item.draft===item.originalDraft) throw stale();
      const traits = writingTraits(item.originalDraft,item.draft);
      data.styles = [...new Set([...traits,...data.styles.filter(s=>!traits.some(t=>t.startsWith('Sikta') && s.startsWith('Sikta')))])].slice(0,20);
      break;
    }
    case 'daily-forget': data.styles = id ? data.styles.filter(s=>s!==id) : []; break;
    case 'daily-mode': {
      const mode = dailyModeSchema.parse(JSON.parse(input.mode));
      if (mode.accountId && !workspace.settings.accounts.some(a=>a.id===mode.accountId)) throw stale();
      data.modes = [...data.modes.filter(m=>m.name!==mode.name),mode]; data.mode=mode.name; break;
    }
    case 'daily-select': case 'daily-remove-mode':
      if (id && !data.modes.some(m=>m.name===id)) throw stale();
      if (action==='daily-remove-mode') data.modes = data.modes.filter(m=>m.name!==id);
      data.mode=action==='daily-select' && id ? id : undefined; break;
    case 'daily-rule': setRule(dailyRuleSchema.parse(JSON.parse(input.rule))); break;
    case 'daily-remove-rule': data.rules=data.rules.filter(r=>r.kind!==id); break;
    case 'daily-propose': {
      const proposal=dailyLanguage(input.text);
      if (!proposal) throw new Error('Ange exempelvis ”Kontrollera mejlen varje vardag kl 08” eller ”Veckorapport varje fredag kl 15”.');
      data.proposal=proposal; break;
    }
    case 'daily-cancel': case 'daily-confirm': {
      const pending=data.proposal;
      if (!pending || JSON.stringify(pending)!==input.proposal) throw stale();
      delete data.proposal;
      if (action==='daily-cancel') break;
      if ('rule' in pending) setRule(pending.rule);
      else if (pending.schedule.task==='weekly') data.weekly=pending.schedule;
      else return pending.schedule;
      break;
    }
    case 'daily-retention':
      data.retentionDays=input.days==='' ? undefined : Number(input.days);
      delete data.lastCleanup; delete data.cleanupError; break;
    case 'daily-unsubscribe': delete data.weekly; break;
    default: throw new Error('Okänd åtgärd.');
  }
  if (!dailyStateSchema.safeParse(data).success) throw new Error('Kontrollera värdena eller frigör plats genom att ta bort en äldre post.');
}

export function dailyPulse(data: DailyState, view: DailyView, now: Date, zone: string): string[] {
  const ids: string[] = [];
  for (const p of data.commitments) {
    if (!p.notified && p.due && Date.parse(p.due)<=now.getTime() && view.rows.some(r=>r.kind==='commitment' && r.id===p.id)) {
      p.notified=true; ids.push(p.id);
    }
  }
  const stamp=wallMinute(now,zone), day=stamp.slice(0,10), weekday=new Date(day+'T00:00Z').getUTCDay() || 7;
  const weekly=data.weekly;
  if (weekly && (!weekly.days.length || weekly.days.includes(weekday)) && stamp.slice(11)>=weekly.time &&
    (!data.report || wallMinute(new Date(data.report.at),zone).slice(0,10)!==day)) {
    data.report={at:now.toISOString(),text:view.reportText}; ids.push(key('weekly',day));
  }
  for (const row of view.rows) {
    if (!row.notice || row.notice==='price') continue;
    const token=key(row.id,row.kind,row.at,row.due);
    if (!data.notified.includes(token)) { ids.push(token); data.notified.push(token); }
  }
  data.notified=data.notified.slice(-500);
  return ids;
}
