import { setTimeout as delay } from 'node:timers/promises';
import type { AssistantAccount, AssistantActivity, AssistantCheckpoint, AssistantCoverage, AssistantItem } from '../shared/assistant';
import { AssistantBrowserError, assistantMissingCoverageAreas, type AssistantBrowser, type AssistantInboxGap, type AssistantSeenRow } from './assistant-browser';

type Snapshot = Record<string, unknown>;
type Area = 'inbox' | 'sent';
type MailCheckTools = {
  lookbackDays: number;
  savedThreads: readonly AssistantItem[];
  activity: (stage: AssistantActivity['stage'], area: Area, tabId?: number) => Promise<void>;
  prepare?: () => Promise<Snapshot>;
  gap: () => AssistantInboxGap | undefined;
  checkpoints: () => readonly AssistantCheckpoint[];
  coverage: () => AssistantCoverage;
  active: () => boolean;
  observe?: (tool: string, value: Snapshot, elapsed: number) => void;
};
const tab = (read?: Snapshot) => typeof read?.tabId === 'number' && read.tabId > 0 ? read.tabId : undefined;
const inArea = (read: Snapshot, area: Area) => Array.isArray(read.areas) && read.areas.includes(area);
const ready = (read?: Snapshot) => read?.view === 'detail' && !!read.sourceId && !!read.messageId && !!read.observationId
  && (read.historyComplete === true && read.truncated !== true || read.attachmentReviewAvailable === true);

function firstThreadId(value: unknown): string | undefined {
  if (!Array.isArray(value)) return;
  for (const entry of value) {
    if (typeof entry === 'string') return entry;
    if (typeof entry?.threadId === 'string') return entry.threadId;
  }
}

/** Navigation stays with the verified browser host. The worker receives one assessment at a time. */
export class AssistantMailCheck {
  private initial?: Snapshot;
  private current?: Snapshot;
  private pending?: Snapshot;
  private fallback?: string;
  private readonly foldersAttempted = new Set<string>();
  private readonly savedAttempted = new Set<string>();
  private savedGaps = 0;

  private stop(message: string, snapshot?: Snapshot) {
    this.fallback = message;
    return { ...snapshot, status: 'fallback', message };
  }

  private checkActive(tools: MailCheckTools) {
    if (!tools.active()) throw new Error('Mejlkontrollen har stoppats.');
  }
  private async list(read: () => Promise<Snapshot>, tools: MailCheckTools) {
    const started = Date.now(), result = await read();
    if (result.apiRead !== true) tools.observe?.('browser_open', result, Date.now() - started);
    return result;
  }

  private async direct(browser: AssistantBrowser, account: AssistantAccount, id: string) {
    try { return await browser.readThread(account, id); }
    catch (error) {
      if (error instanceof AssistantBrowserError && error.code === 'direct-read-failed') return undefined;
      throw error;
    }
  }

  private async click(browser: AssistantBrowser, tabId: number, ref: string, tools: MailCheckTools, expect: (read: Snapshot) => boolean) {
    this.checkActive(tools);
    await browser.action('browser_click', { tabId, ref });
    return browser.readOpenedMail(tabId, expect, tools.active);
  }

  private async thread(browser: AssistantBrowser, area: Area, read: Snapshot | undefined, tools: MailCheckTools) {
    if (!read) return this.stop('Raden kunde inte bindas till en verifierad tråd. Läs den aktuella vyn eller rapportera delvis täckning.');
    const tabId = tab(read);
    if (!ready(read) && tabId && read.view === 'detail') {
      this.checkActive(tools);
      if (read.attachmentReviewCandidate) {
        await delay(550);
        this.checkActive(tools);
        const fresh: Snapshot = { tabId, ...await browser.read(tabId) };
        if (fresh.sourceId !== read.sourceId || fresh.messageId !== read.messageId)
          return this.stop('Tråden ändrades medan bilagan kontrollerades. Läs den aktuella vyn igen.', fresh);
        read = fresh;
      } else if (read.historyComplete === false && !read.truncated) {
        const started = Date.now();
        const expanded = await browser.action('browser_expand_thread', { tabId });
        if (expanded && typeof expanded === 'object') {
          read = { tabId, ...expanded };
          tools.observe?.('browser_expand_thread', read, Date.now() - started);
        }
      }
    }
    if (!ready(read)) return this.stop('Hela den verifierade tråden kunde inte läsas. Använd kontots läsvy eller begär hjälp.', read);
    this.pending = read;
    await tools.activity('reviewing', area, tabId);
    return { ...read, status: 'thread' };
  }

  private async readSent(browser: AssistantBrowser, account: AssistantAccount, initial: Snapshot, tools: MailCheckTools) {
    await tools.activity('reading', 'sent', tab(this.current));
    this.checkActive(tools);
    const sent = initial.apiRead ? initial : await this.list(() => browser.mailboxFolder(account, 'sent'), tools);
    this.current = sent;
    if (sent.status !== 'ready') return this.stop(String(sent.message || 'Skickat kunde inte läsas.'), sent);

    const isSent = inArea(sent, 'sent');
    if (isSent && sent.view === 'empty') return;
    const id = firstThreadId(sent.sentThreads ?? sent.listedThreads);
    let read = id ? await this.direct(browser, account, id) : undefined;
    const tabId = tab(sent);
    if (!ready(read) && tabId && isSent) {
      if (sent.view === 'detail') read = sent;
      else {
        const ref = await browser.firstMessageRef(tabId);
        if (ref) read = await this.click(browser, tabId, ref, tools, value => inArea(value, 'sent'));
      }
    }
    if (tab(read)) this.current = read;
    return this.thread(browser, 'sent', read, tools);
  }

  async next(browser: AssistantBrowser, account: AssistantAccount, tools: MailCheckTools) {
    const pending = this.pending;
    if (pending && !tools.checkpoints().some(entry => entry.accountId === account.id && entry.threadId === pending.sourceId && entry.messageId === pending.messageId))
      return { ...pending, status: 'thread', message: 'Bedöm och spara den tidigare lästa tråden före nästa läsning.' };
    this.pending = undefined;
    if (this.fallback) return { status: 'fallback', message: this.fallback };
    try {
      this.checkActive(tools);
      if (!this.initial) {
        await tools.activity('opening', 'inbox');
        this.checkActive(tools);
        this.initial = this.current = await this.list(() => tools.prepare?.() ?? browser.open(account, undefined, { lookbackDays: tools.lookbackDays }), tools);
        if (this.initial.status !== 'ready') return this.stop(String(this.initial.message || this.initial.warning || 'Kontots mejlvy kunde inte öppnas.'), this.initial);
        if (!this.initial.apiRead && !browser.inboxListed.has(account.id)) {
          this.checkActive(tools);
          this.current = await this.list(() => browser.mailboxFolder(account, 'inbox'), tools);
          if (!browser.inboxListed.has(account.id)) return this.stop('Inkorgens lista kunde inte verifieras.', this.current);
        }
      }
      const missing = assistantMissingCoverageAreas('check-mail', browser.readingProofs.get(account.id) ?? []);
      if (missing.includes('sent')) {
        const sent = await this.readSent(browser, account, this.initial, tools);
        if (sent) return sent;
      }
      const folder = browser.pendingMailFolders(account.id).find(entry => !this.foldersAttempted.has(entry.id));
      if (folder) {
        this.foldersAttempted.add(folder.id);
        await tools.activity('reading', 'inbox', tab(this.current));
        this.checkActive(tools);
        this.current = await this.list(() => browser.open(account, folder.url), tools);
        if (this.current.status === 'login') return this.stop(String(this.current.message || 'Kontot behöver loggas in.'), this.current);
        // A missing folder remains in coverage. Other folders and rows can still be assessed.
        return { status: 'continue' };
      }
      const gap = tools.gap();
      const row = gap?.limitReached ? undefined : gap?.due[0];
      if (!row) {
        const saved = !gap?.limitReached && tools.savedThreads.find(item => !this.savedAttempted.has(item.threadId)
          && !tools.checkpoints().some(entry => entry.accountId === account.id && entry.threadId === item.threadId));
        if (saved) {
          this.savedAttempted.add(saved.threadId);
          await tools.activity('reading', 'inbox', tab(this.current)); this.checkActive(tools);
          const read = this.current = await browser.open(account, saved.sourceUrl);
          if (read.status === 'login') return this.stop(String(read.message || 'Kontot behöver loggas in.'), read);
          if (read.sourceId === saved.threadId && ready(read)) return await this.thread(browser, 'inbox', read, tools);
          this.savedGaps++;
          return { status: 'continue' };
        }
        const coverage = tools.coverage();
        const message = this.savedGaps ? `${this.savedGaps} sparade svarstrådar kunde inte verifieras. ${coverage.message}`.slice(0, 2000) : coverage.message;
        return { status: 'done', coverage: { accountId: coverage.accountId, status: this.savedGaps ? 'partial' : coverage.status, message } };
      }
      await tools.activity('reading', 'inbox', tab(this.current));
      this.checkActive(tools);
      if (browser.canReadThread(account.id, row.key)) {
        // Gmail's print read also checks the live row for drafts; the inbox list must be visible.
        if (account.provider === 'gmail' && !browser.currentRowRef(row) && !(this.current?.view === 'list' && inArea(this.current, 'inbox'))) {
          this.current = await this.list(() => browser.mailboxFolder(account, 'inbox'), tools);
          if (this.current.status !== 'ready') return this.stop(String(this.current.message || 'Inkorgen kunde inte läsas.'), this.current);
          this.checkActive(tools);
        }
        const read = await this.direct(browser, account, row.key);
        const linkedGmail = account.provider === 'gmail' && tools.savedThreads.some(item => item.threadId === read?.sourceId);
        if (ready(read) && !linkedGmail) return await this.thread(browser, 'inbox', read, tools);
        if (read && typeof read.url === 'string') {
          this.checkActive(tools);
          const web = await browser.open(account, read.url);
          this.current = web;
          return await this.thread(browser, 'inbox', web, tools);
        }
      }
      return await this.readInboxRow(browser, account, row, tools);
    } catch (error) {
      if (!tools.active()) throw error;
      const info = error instanceof AssistantBrowserError ? { code: error.code, browserStatus: error.status } : {};
      return this.stop(error instanceof Error ? error.message : 'Lässteget kunde inte verifieras.', { accountId: account.id, tabId: tab(this.current), ...info });
    }
  }

  private async readInboxRow(browser: AssistantBrowser, account: AssistantAccount, row: AssistantSeenRow, tools: MailCheckTools) {
    let ref = browser.currentRowRef(row);
    if (!ref) {
      this.checkActive(tools);
      this.current = await this.list(() => row.folderUrl ? browser.open(account, row.folderUrl) : browser.mailboxFolder(account, 'inbox'), tools);
      const fresh = browser.inboxRows.get(account.id)?.get(row.key);
      if (fresh && fresh.version !== row.version) return { status: 'continue' };
      if (fresh) {
        row = fresh;
        ref = browser.currentRowRef(row);
      }
    }
    if (!ref) return this.stop('Den aktuella inkorgsraden saknar säker öppningsreferens. Läs inkorgen igen.', this.current);
    const matches = (read: Snapshot) => {
      if (!read.sourceId) return false;
      return read.sourceId === row.key || browser.rowThreads.get(`${account.id}\0${row.key}`) === read.sourceId
        || row.native && read.messageId === row.version;
    };
    const result = await this.click(browser, row.tabId, ref, tools, matches);
    if (result) this.current = result;
    return this.thread(browser, 'inbox', result, tools);
  }
}
