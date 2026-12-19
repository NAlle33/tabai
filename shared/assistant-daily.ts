import * as z from 'zod';
import { dateTimeSchema } from './stable-schemas';

const id = z.string().min(1).max(100);
const label = z.string().trim().min(1).max(120);
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const ruleLabels = {
  invoice: 'Faktura i mejl · föreslå ärende',
  waiting: 'Uteblivet svar · förbered uppföljning',
  price: 'Pris under gränsen · avisera',
  meeting: 'Inför möte · sammanställ underlag',
  failed: 'Misslyckat arbetsflöde · föreslå lösning',
};
export const dailyRuleSchema = z.object({
  kind: z.enum(['invoice', 'waiting', 'price', 'meeting', 'failed']),
  limit: z.number().positive().max(1e12).optional(),
  watchId: id.optional(), enabled: z.boolean(),
}).strict().superRefine((rule, ctx) => {
  const max = rule.kind === 'waiting' ? 365 : rule.kind === 'meeting' ? 1440 : undefined;
  if ((max && (!rule.limit || !Number.isInteger(rule.limit) || rule.limit > max)) || (rule.kind === 'price' && !rule.limit))
    ctx.addIssue({ code: 'custom', message: 'Kontrollera gränsvärdet för regeln.' });
});
export type DailyRule = z.infer<typeof dailyRuleSchema>;
export const dailyModeSchema = z.object({ name: label, accountId: id.optional(), urgent: z.boolean(), watches: z.boolean() }).strict();
export type DailyMode = z.infer<typeof dailyModeSchema>;
const promise = z.object({
  id, itemId: id, accountId: id.optional(), acceptedAt: dateTimeSchema.optional(), title: z.string().max(360), owner: label, due: dateTimeSchema.optional(), notified: z.boolean().optional(),
}).strict();
const row = z.object({
  kind: z.enum(['reply','meeting','case','watch','failed','waiting','action','commitment','run']),
  id, title: z.string().max(200), at: dateTimeSchema, urgent: z.boolean(),
  notice: z.enum(['price','meeting','waiting','failed']).optional(), accountId: id.optional(), due: z.string().max(120).optional(), detail: z.string().max(600).optional(),
}).strict();
export type DailyRow = z.infer<typeof row>;
const schedule = z.object({ time, days: z.array(z.number().int().min(1).max(7)).max(7),
  task: z.enum(['weekly','check-mail','follow-ups','prepare-meeting','my-day']) }).strict();
export const dailyProposalSchema = z.union([z.object({ rule: dailyRuleSchema }).strict(), z.object({ schedule }).strict()]);
export type DailyProposal = z.infer<typeof dailyProposalSchema>;
export const dailyStateSchema = z.object({
  modes: z.array(dailyModeSchema).max(16), mode: label.optional(), rules: z.array(dailyRuleSchema).max(5),
  commitments: z.array(promise).max(100), hidden: z.array(id).max(500), styles: z.array(label).max(20),
  proposal: dailyProposalSchema.optional(), weekly: schedule.optional(), report: z.object({ at: dateTimeSchema, text: z.string().max(2000) }).optional(),
  notified: z.array(id).max(500),
  retentionDays: z.number().int().min(1).max(3650).optional(),
  lastCleanup: dateTimeSchema.optional(), cleanupError: z.boolean().optional(),
}).strict();
export type DailyState = z.infer<typeof dailyStateSchema>;
export const dailyViewSchema = dailyStateSchema.omit({hidden:true,notified:true}).extend({
  rows: z.array(row).max(600), suggestions: z.array(promise).max(100),
  links: z.array(z.object({ id, itemIds: z.array(id).min(1).max(100), title: z.string().max(200), caseId: id.optional() }).strict()).max(100),
  reportText: z.string().max(2000), warning: z.string().max(500).optional(),
}).strict();
export type DailyView = z.infer<typeof dailyViewSchema>;
export const weekDays = ['måndag','tisdag','onsdag','torsdag','fredag','lördag','söndag'];
export const dailyTasks = { weekly: 'Veckorapport', 'check-mail': 'Kontrollera mejlen', 'follow-ups': 'Följ upp', 'prepare-meeting': 'Förbered möte', 'my-day': 'Min dag' };
export function describeProposal(proposal: DailyProposal) {
  if ('rule' in proposal) {
    const {kind,limit} = proposal.rule;
    return ruleLabels[kind] + (limit ? ' · ' + limit + (kind === 'price' ? ' kr' : kind === 'meeting' ? ' minuter' : ' dagar') : '');
  }
  const { task, days, time } = proposal.schedule;
  return dailyTasks[task] + ' · ' + (days.length ? days.map(d => weekDays[d-1]).join(', ') : 'varje dag') + ' kl. ' + time;
}
const formats = new Map<string, Intl.DateTimeFormat>();
export function wallMinute(date: Date, zone: string): string {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
    if (formats.size >= 16) formats.clear();
    formats.set(zone, format);
  }
  return format.format(date).replace(' ', 'T');
}
/** Round-trip the requested local minute. Reject a DST gap and prefer the first occurrence of a repeated hour. */
export function fromWallMinute(value: string, zone: string): string | undefined {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return;
  const target = Date.parse(value + ':00Z');
  if (!Number.isFinite(target)) return;
  for (const sample of [target-86400000, target, target+86400000]) {
    const offset = Date.parse(wallMinute(new Date(sample), zone) + ':00Z') - sample;
    const candidate = new Date(target - offset);
    if (wallMinute(candidate, zone) === value) return candidate.toISOString();
  }
}
