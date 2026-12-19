import { assistantNeedsNewMailCheck, assistantMailRow, type AssistantItem, type AssistantRun, type AssistantWorkspace } from '../shared/assistant';
import type { AssistantMailMethods } from './assistant-mail-methods';

export const isSendLocked = (item: AssistantItem) => ["sending", "uncertain"].includes(item.status);
const accountProgress = (run: AssistantRun) => run.checkpoints ? run.coverage.map(entry => ({ accountId: entry.accountId, reviewedThreads: run.checkpoints!.filter(checkpoint => checkpoint.accountId === entry.accountId).length })) : run.accountProgress;
export const compactRun = (run: AssistantRun): AssistantRun => ({
  ...run,
  canContinue: run.externalEffect === 'possible' || assistantNeedsNewMailCheck(run) ? false : run.canContinue ?? (run.task !== "send" && !!run.scanKey && !run.question && (run.status === "paused" || run.status === "failed" || run.status === "review" && run.coverage.some(entry => entry.status !== "checked") || run.status === "waiting" && !!run.help)),
  instructions: undefined,
  question: undefined,
  checkpoints: undefined,
  accountProgress: accountProgress(run),
  help: undefined,
  helps: undefined,
  summary: run.summary.slice(0, 2000),
  message: run.message.slice(0, 500),
  // The archived scan keeps full coverage for continuation. History only
  // shows its short explanation, so large folder lists do not fill the panel.
  coverage: run.coverage.map(({ mail: _mail, ...entry }) => ({ ...entry, message: entry.message.slice(0, 300) })),
});

// Keep the panel projection separate from durable state and the controller queue.
export function projectWorkspace(source: AssistantWorkspace, viewOffset: number, requestedCaseOffset: number, caseItem: (id:string)=>AssistantItem | undefined, mailMethods: AssistantMailMethods, mailMethodsError?:string): AssistantWorkspace {
  const workspace = structuredClone(source);
  try { workspace.mailMethods = mailMethods.views(workspace.settings.accounts); }
  catch (error) { workspace.mailMethodsError = error instanceof Error ? error.message.slice(0, 1000) : 'Mejlmetoderna kunde inte läsas.'; }
  workspace.mailMethodsError ??= mailMethodsError;
  if (workspace.current) { workspace.current.accountProgress = accountProgress(workspace.current); workspace.current.checkpoints = undefined; }
  // Keep the shared panel transport bounded without dropping private records.
  workspace.history = workspace.history.map(compactRun);
  const allItems = workspace.items;
  const openedUnanswered = allItems.filter(item => item.opened && item.kind === "reply" && item.status === "open").length;
  if (openedUnanswered) workspace.openedUnanswered = openedUnanswered;
  const allCases = workspace.cases ?? [];
  const caseOffset = Math.min(requestedCaseOffset, Math.max(0, allCases.length - 1));
  workspace.cases = allCases.slice(caseOffset, caseOffset + 10);
  while (workspace.cases.length > 1 && Buffer.byteLength(JSON.stringify(workspace.cases)) > 250_000) workspace.cases.pop();
  if (allCases.length > workspace.cases.length || caseOffset) workspace.casePage = { offset: caseOffset, total: allCases.length, ...(caseOffset + workspace.cases.length < allCases.length ? { nextOffset: caseOffset + workspace.cases.length } : {}) };
  const linkedIds = new Set(workspace.cases.flatMap(entry => entry.links.filter(link => link.kind === 'item').map(link => link.itemId)));
  const lockedIds = new Set(allItems.filter(isSendLocked).map(item => item.id));
  const previews = [...linkedIds].sort((a, b) => Number(lockedIds.has(b)) - Number(lockedIds.has(a)));
  workspace.caseItems = previews.slice(0, 100).map(id => caseItem(id)).filter((item): item is AssistantItem => !!item).map(({id,title,status,kind,accountId,sourceUrl,deadline}) => ({id,title,status,kind,accountId,sourceUrl,deadline}));
  workspace.accountTests = workspace.accountTests?.map(test => ({ ...test, steps: test.steps.map(step => ({ ...step, message: step.message.slice(0, 300) })) }));
  if (viewOffset || Buffer.byteLength(JSON.stringify(workspace)) > 750_000) {
    workspace.mailRows = allItems.map(assistantMailRow);
    const offset = Math.min(viewOffset, Math.max(0, allItems.length - 1));
    workspace.items = [];
    for (const item of allItems.slice(offset, offset + 10)) {
      workspace.items.push(item);
      if (Buffer.byteLength(JSON.stringify(workspace)) > 750_000 && workspace.items.length > 1) { workspace.items.pop(); break; }
    }
    const nextOffset = offset + workspace.items.length;
    workspace.itemPage = { offset, total: allItems.length, ...(nextOffset < allItems.length ? { nextOffset } : {}) };
  }
  return workspace;
}
