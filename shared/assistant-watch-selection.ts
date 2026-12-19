import { assistantPageAddress, assistantPageAddressForModel, assistantPageIsMail, assistantShareablePage } from './assistant-page';
import { assistantWebLocalHost } from './assistant-web-host';
import type { AssistantWatchSelection } from './assistant-services';

/** Keep the same public source on both sides. A hidden token must never turn into a different URL to monitor. */
export function assistantWatchPage(value: string): string {
  const page = assistantPageAddress(value);
  if (!page || !assistantShareablePage(page) || assistantPageIsMail(page) || assistantWebLocalHost(new URL(page).hostname))
    throw new Error('Välj en offentlig webbsida utanför mejl, kalender och det lokala nätverket.');
  const url = new URL(value);
  if (url.username || url.password || url.hash) throw new Error('Välj sidans offentliga direktadress utan inloggning eller fragment.');
  // The page-sharing redaction rule hides credentials and opaque path segments.
  const exposed = new URL(assistantPageAddressForModel(page));
  if (page.length > 2000 || exposed.pathname !== url.pathname || exposed.searchParams.toString() !== url.searchParams.toString())
    throw new Error('Adressen kan innehålla privata uppgifter. Öppna en offentlig direktlänk utan extra parametrar och försök igen.');
  return page;
}

export const assistantWatchWords = (text: string) => text.replace(/\s+/gu, ' ').trim();

/** One unambiguous number, including Swedish thousands separators and decimal commas. */
export function assistantWatchNumber(text: string): { amount: number; unit: string } | undefined {
  const values = [...assistantWatchWords(text).matchAll(/[+−-]?(?:\d{1,3}(?: \d{3})+|\d+)(?:[.,]\d+)?/gu)];
  if (values.length !== 1) return;
  const [match] = values, amount = Number(match[0].replaceAll(' ', '').replace('−', '-').replace(',', '.'));
  if (!Number.isFinite(amount)) return;
  const after = match.input.slice(match.index + match[0].length).trim(), before = match.input.slice(0, match.index).trim();
  const unit = after.match(/^[\p{L}%€$£°µ/²³]+/u)?.[0] ?? before.match(/(?:SEK|EUR|USD|[€$£])$/i)?.[0] ?? 'antal';
  return { amount, unit: unit.slice(0, 30) };
}

export function assistantWatchCondition(selection: AssistantWatchSelection): string {
  switch (selection.kind) {
    case 'price': return 'Priset sjunker jämfört med den senaste avläsningen.';
    case 'stock': return 'Varan går från slut i lager till i lager.';
    case 'text': return 'Den markerade texten ändras jämfört med den senaste avläsningen.';
    case 'threshold': return `Värdet passerar ${selection.direction === 'above' ? 'över' : 'under'} ${String(selection.threshold).replace('.', ',')} ${selection.initial.unit}.`;
  }
}
