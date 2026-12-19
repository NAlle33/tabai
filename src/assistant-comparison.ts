import { assistantCompareAmount, assistantCompareSameSite, type AssistantChatCompareRow } from '../shared/assistant-chat';

/** A page address as the comparison check matches it: http(s) only, without its fragment. */
export function assistantComparePageKey(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    url.hash = '';
    return url.href;
  } catch { return undefined; }
}
const AMOUNT_SPACE = /[ \u00a0\u2007\u2009\u202f]/;
const AMOUNT_RUN = /\d[\d.,]*(?:[ \u00a0\u2007\u2009\u202f]\d[\d.,]*)*/g;
/**
 * Free shipping as a shop writes it, always with a shipping word: "Fri frakt", "Gratis frakt",
 * "Fri leverans", "Fraktfritt", "Frakt: gratis" or "Frakt 0 kr". A lone "Fri retur" or
 * "Gratis inslagning" is not about shipping.
 */
const FREE_SHIPPING = /(?<!\p{L})(?:(?:fri|fritt|gratis)\s*(?:frakt|leverans|hemleverans)|(?:frakt|leverans)(?:fri|fritt)|(?:frakt|leverans)\s*:?\s*(?:fri|fritt|gratis|0(?:[.,]0{1,2})?\s*(?:kr|:-|sek)))(?!\p{L})/iu;
/** One number without spaces: a separator before one or two final digits is the decimal point, before three a thousands separator. */
function pageAmount(part: string): number | undefined {
  const last = Math.max(part.lastIndexOf('.'), part.lastIndexOf(','));
  if (last < 0) return Number(part);
  const head = part.slice(0, last).replace(/[.,]/g, '');
  const tail = part.slice(last + 1);
  if (!/^\d+$/.test(head) || !/^\d+$/.test(tail) || tail.length > 3) return undefined;
  return Number(tail.length === 3 ? `${head}${tail}` : `${head}.${tail}`);
}
/**
 * The amounts in text a page returned, in whole cents. Spaces and no-break spaces
 * group thousands, "," or "." is the decimal point or a thousands separator by the
 * digits after it, and "kr", ":-", ",-", "SEK" or "€" around a number change nothing:
 * "1 249 kr", "1249:-", "1 249,00 SEK" and "€12.99" read as 1249, 1249, 1249 and 12.99.
 */
export function assistantPageAmounts(text: string): Set<number> {
  const amounts = new Set<number>();
  for (const [run] of text.matchAll(AMOUNT_RUN)) {
    const parts = run.split(AMOUNT_SPACE).map(part => part.replace(/[.,]+$/, ''));
    for (let index = 0; index < parts.length;) {
      let joined = parts[index++];
      // Space-separated thousands can end in a group with decimals.
      if (/^\d{1,3}$/.test(joined)) {
        while (index < parts.length && /^\d{3}(?:[.,]\d{1,2})?$/.test(parts[index])) {
          joined += parts[index++];
          if (/[.,]/.test(joined)) break;
        }
      }
      const value = pageAmount(joined);
      if (value !== undefined && Number.isFinite(value)) amounts.add(cents(value));
    }
  }
  return amounts;
}
const cents = (value: number) => Math.round(value * 100);

/**
 * The pages a turn read, for its comparison rows: each page by the address it was read
 * at, with the amounts in the text the turn returned to the model from it, and the
 * addresses a row may name for it. That is the page's own address, and the address
 * web_open was asked for when the page that loaded is an http(s) page on the same site;
 * a redirect elsewhere or a blank tab leaves the requested address unread.
 */
export class AssistantComparePages {
  /** Read page → the amounts its text showed, and whether it offers free shipping. */
  private readonly pages = new Map<string, { amounts: Set<number>; free: boolean }>();
  /** Row address → the read pages it names. */
  private readonly names = new Map<string, Set<string>>();
  /** Requested address → where its page ended up instead, for a clear refusal. */
  private readonly moved = new Map<string, string>();
  /** A page web_open or web_read returned; `requested` is the address web_open was asked to open. */
  read(result: unknown, requested?: string): void {
    const url = this.text(result, 'url');
    const read = assistantComparePageKey(url);
    const asked = requested === undefined ? undefined : assistantComparePageKey(requested);
    if (read) {
      this.record(read, result);
      for (const key of [read, asked]) {
        if (!key || !assistantCompareSameSite(key, read)) continue;
        const pages = this.names.get(key) ?? new Set<string>();
        pages.add(read);
        this.names.set(key, pages);
      }
    }
    if (asked && (!read || !assistantCompareSameSite(asked, read))) this.moved.set(asked, url || 'about:blank');
  }
  /** web_find's matches are more text the turn read from a page. */
  found(result: unknown): void {
    const read = assistantComparePageKey(this.text(result, 'url'));
    if (read) this.record(read, result);
  }
  private text(result: unknown, field: string): string {
    const value = result && typeof result === 'object' ? (result as Record<string, unknown>)[field] : undefined;
    return typeof value === 'string' ? value : '';
  }
  /** The page's own text the model was given: its title, text, listed elements and find matches. */
  private record(read: string, result: unknown): void {
    const page = this.pages.get(read) ?? { amounts: new Set<number>(), free: false };
    for (const field of ['title', 'text', 'elements', 'matches']) {
      const text = this.text(result, field);
      for (const amount of assistantPageAmounts(text)) page.amounts.add(amount);
      page.free ||= FREE_SHIPPING.test(text);
    }
    this.pages.set(read, page);
  }
  /** Every read page a row's address names, merged. */
  private page(url: string): { amounts: Set<number>; free: boolean } {
    const merged = { amounts: new Set<number>(), free: false };
    const key = assistantComparePageKey(url);
    for (const read of (key && this.names.get(key)) || []) {
      const page = this.pages.get(read);
      if (!page) continue;
      for (const amount of page.amounts) merged.amounts.add(amount);
      merged.free ||= page.free;
    }
    return merged;
  }
  /**
   * Why a comparison cannot be shown, one sentence per row the model can act on: a row's
   * address must name a page this turn read (the turn's own record, never message text),
   * its price must be an amount on that page, and one card compares prices in one currency.
   */
  rejections(rows: readonly AssistantChatCompareRow[]): string[] {
    const problems = rows.flatMap((row, index) => {
      const name = `Rad ${index + 1} (${row.shop})`;
      const key = assistantComparePageKey(row.url);
      if (!key) return [`${name}: adressen är ingen vanlig webbsida (http eller https).`];
      if (!this.names.has(key)) {
        const moved = this.moved.get(key);
        if (moved) return [`${name}: ${row.url} öppnades, men sidan som lästes var ${moved}, inte en sida på samma webbplats. Ange adressen som web_open eller web_read gav om det är butikens produktsida, eller ta bort raden.`];
        return [`${name}: ${row.url} har inte öppnats eller lästs med web_open eller web_read i det här svaret. Öppna butikens sida och läs priset där, eller ta bort raden.`];
      }
      if (!this.page(row.url).amounts.has(cents(row.price))) return [`${name}: Priset ${assistantCompareAmount(row.price, row.currency)} står inte på sidan ${row.url} som lästes. Läs om sidan eller ta bort raden.`];
      return [];
    });
    const currencies = [...new Set(rows.map(row => row.currency))];
    if (currencies.length > 1) problems.push(`Raderna har olika valutor (${currencies.join(', ')}). En jämförelse sorteras på summan och visar en valuta; ta bara med rader i samma valuta och räkna aldrig om priser själv.`);
    return problems;
  }
  /**
   * The rows as the card shows them: shipping stays when it is an amount on the row's
   * page, or free (0) on a page that offers free shipping; otherwise it is unknown, and
   * the row counts with its price alone. Returns the shops whose shipping became unknown.
   */
  shown<T extends AssistantChatCompareRow>(rows: readonly T[]): { rows: T[]; unknownShipping: string[] } {
    const unknownShipping: string[] = [];
    const shown = rows.map(row => {
      if (row.shipping === undefined) return row;
      const page = this.page(row.url);
      if (row.shipping === 0 ? page.free : page.amounts.has(cents(row.shipping))) return row;
      unknownShipping.push(row.shop);
      const { shipping: _unverified, ...rest } = row;
      return rest as T;
    });
    return { rows: shown, unknownShipping };
  }
}

