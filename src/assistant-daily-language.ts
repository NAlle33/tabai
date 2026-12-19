import { dailyProposalSchema, fromWallMinute, wallMinute, weekDays, type DailyProposal, type DailyRule } from '../shared/assistant-daily';

const clockPattern = /(?:\bkl(?:ockan)?\.?\s*|\bvid\s+|\b(?=\d{1,2}[:.]\d\d))(\d{1,2})(?:[:.](\d\d))?\b/;
function clock(text: string) {
  const match = clockPattern.exec(text);
  return match && match[1].padStart(2, '0') + ':' + (match[2] ?? '00');
}
const numbers = ['noll','en','två','tre','fyra','fem','sex','sju','åtta','nio','tio'];
const amount = (text: string) => numbers.indexOf(text) > 0 ? numbers.indexOf(text) : Number(text.replace(/\s/g,'').replace(',','.'));
const weekday = (text: string, day: string) => new RegExp('\\b' + day + '(?:ar|en)?\\b').test(text);

/** Only proposes one of the local, reversible actions. Ordinary conversation falls through to the model. */
export function dailyLanguage(source: string): DailyProposal | undefined {
  const text = source.toLocaleLowerCase('sv').trim();
  if (text.length > 500) return;
  if (/^(?:(?:skapa|lägg till|aktivera|ändra|gör|sätt upp) (?:en )?(?:ny )?(?:automatiserings)?regel|när |om )/.test(text)) {
    const limit = /(\d[\d\s]*(?:,\d+)?|en|två|tre|fyra|fem|sex|sju|åtta|nio|tio)\s*(dag|minut|kr|kronor|sek)/.exec(text);
    let kind: DailyRule['kind'] | undefined;
    if (/faktura/.test(text)) kind = 'invoice';
    else if (/inte svarat|uteblivet svar|uppföljning|ej svar/.test(text)) kind = 'waiting';
    else if (/pris/.test(text) && /under|lägre än/.test(text)) kind = 'price';
    else if (/möte/.test(text)) kind = 'meeting';
    else if (/arbetsflöde|recept/.test(text) && /misslyck|fel/.test(text)) kind = 'failed';
    if (!kind) return;
    const value = kind === 'price' || kind === 'waiting' || kind === 'meeting'
      ? limit ? amount(limit[1]) : kind === 'meeting' ? 30 : kind === 'waiting' ? 7 : undefined : undefined;
    return dailyProposalSchema.safeParse({ rule: { kind, enabled:true, limit:value } }).data;
  }
  // A single local proposal cannot represent more than one schedule.
  // Leave the complete request to the chat's ordinary routine cards.
  if (text.match(new RegExp(clockPattern, 'g'))?.length !== 1) return;
  const time = clock(text);
  if (!time || !/varje|vardag|dagligen|schemalägg|varannan|på .*dagar|morgonöversikt/.test(text) || /varannan/.test(text)) return;
  const task = /veckorapport/.test(text) ? 'weekly' : /följ upp|väntar/.test(text) ? 'follow-ups' :
    /förbered.*möte/.test(text) ? 'prepare-meeting' : /min dag|morgon|översikt/.test(text) ? 'my-day' : /mejl|inkorg/.test(text) ? 'check-mail' : undefined;
  if (!task) return;
  const days = /vardag/.test(text) ? [1,2,3,4,5] : weekDays.flatMap((day,i) => weekday(text,day) ? [i+1] : []);
  if (!days.length && !/varje (?:dag|morgon|kväll)|dagligen/.test(text)) return;
  return dailyProposalSchema.safeParse({schedule: {time,days,task}}).data;
}

export function suggestedDeadline(quote: string, deadline: string | undefined, firstSeen: string, zone: string): string | undefined {
  const text = (deadline || quote).toLocaleLowerCase('sv');
  if (deadline && /^\d{4}-\d\d-\d\dT\d\d:\d\d.*(?:Z|[+-]\d\d:\d\d)$/.test(deadline) && Number.isFinite(Date.parse(deadline))) return new Date(deadline).toISOString();
  const absolute = text.match(/\b\d{4}-\d\d-\d\d/)?.[0];
  const base = new Date(wallMinute(new Date(firstSeen),zone).slice(0,10) + 'T00:00:00Z');
  const advance = (n: number) => base.setUTCDate(base.getUTCDate()+n);
  const day = weekDays.findIndex(d => weekday(text,d));
  const relative = /(?:inom|om)\s+(\d{1,3}|en|två|tre|fyra|fem|sex|sju|åtta|nio|tio)\s+(arbets)?dag/.exec(text);
  if (!absolute) {
    if (relative) {
      let left = amount(relative[1]);
      while (left > 0) { advance(1); if (!relative[2] || (base.getUTCDay()+6)%7 < 5) left--; }
    } else if (day >= 0) advance((day + 1 - base.getUTCDay() + 7)%7 || 7);
    else if (/i ?morgon/.test(text)) advance(1);
    else if (!/i ?dag/.test(text)) return;
  }
  return fromWallMinute((absolute ?? base.toISOString().slice(0,10))+'T'+(clock(text) || text.match(/t(\d\d:\d\d)/)?.[1] || '09:00'),zone);
}

/** Keep only fixed traits and counts. Message text cannot become instructions for the next run. */
export function writingTraits(original: string, body: string): string[] {
  if (!original.trim() || !body.trim() || body === original) return [];
  const traits: string[] = [];
  if (/^hej\b/i.test(body.trim())) traits.push('Börja med Hej.');
  if (/med vänlig(?:a)? hälsning(?:ar)?\b/i.test(body)) traits.push('Avsluta med en vänlig hälsning.');
  if (/\bmvh\b/i.test(body)) traits.push('Använd Mvh som avslutning.');
  if (body.length < original.length*0.8) traits.push('Håll svaren korta.');
  if (body.includes('\n\n')) traits.push('Använd luftiga stycken.');
  const sentences = body.split(/[.!?]+/).filter(s=>s.trim());
  if (sentences.length) traits.push('Sikta på cirka ' + Math.min(60, Math.ceil(body.trim().split(/\s+/).length/sentences.length)) + ' ord per mening.');
  return traits;
}
