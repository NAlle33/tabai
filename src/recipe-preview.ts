import { randomUUID } from "node:crypto";
import { targetLabel, type RepairSuggestion, type WorkflowPreview } from "../shared/workflow-preview";
import { isSecretParameter, type Action, type Recipe } from "../shared/workflow-schema";
import type { RecordingTarget } from "../shared/recipe-recording";
import { actionExpectation, prepareWorkflow, type RunDeps } from "./tool-orchestration";
import type { RecipeStore } from "./recipe-store";
import { fingerprint } from "./recipe-checkpoints";

const actionsOf = (recipe: Recipe) => Array.isArray(recipe) ? recipe : recipe.actions;

function repairable(action: Action) {
  return !!action.target && !action.target.frameId && !JSON.stringify(action.target).includes("{{")
    && typeof action.args?.tabId !== "object"
    && !(typeof action.args?.tabId === "string" && action.args.tabId.includes("{{"));
}

export function previewRecipe(recipe: Recipe, actions: Action[], deps: RunDeps, skipped = 0): WorkflowPreview {
  const raw = actionsOf(recipe);
  let index = 0;
  try {
    const steps = prepareWorkflow(actions, deps, i => { index = i; }).map(({ action, args, expect }, i) => {
      const template = raw[i];
      let site: string | undefined;
      if (template.tool === "navigate" && typeof template.args?.url === "string" && !template.args.url.includes("{{")) {
        try {
          const url = new URL(template.args.url.includes(":") ? template.args.url : `https://${template.args.url}`);
          if (url.protocol === "http:" || url.protocol === "https:") site = url.origin.slice(0, 300);
        } catch { /* No address fragments or raw arguments in the preview. */ }
      }
      return {
        index: i + 1, tool: action.tool, skipped: i < skipped, repairable: !skipped && repairable(template),
        ...(typeof args.tabId === "number" ? { tabId: args.tabId } : {}),
        ...(template.target ? { target: targetLabel(template.target) } : {}),
        ...(site ? { site } : {}),
        ...(typeof template.args?.action === "string" && /^[a-z_]{1,60}$/.test(template.args.action) ? { action: template.args.action } : {}),
        ...(expect ? { check: (["selector", "url", "fieldValue", "text", "predicate"] as const).find(key => expect[key] !== undefined) } : {}),
      };
    });
    return { revision: fingerprint(recipe), steps };
  } catch {
    throw new Error(`Steg ${index + 1} har ogiltiga argument, mål eller resultatkontroller. Inget har körts.`);
  }
}

type Candidate = { ref: string; documentId: string; role: string; name: string };
type Suggestion = {
  id: string; name: string; revision: string; tabId: number; index: number;
  target: NonNullable<Action["target"]>; identity: Candidate; expires: number;
};

function rankedCandidates(action: Action, nodes: Candidate[]) {
  const old = action.target!;
  const words = (value: string) => value.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const hints = words("name" in old ? old.name : old.selector);
  const roles = "role" in old ? [old.role] : action.tool === "select_option" ? ["combobox"]
    : action.tool === "form_input" ? ["textbox", "checkbox", "radio"] : ["button", "link", "menuitem", "tab", "switch", "checkbox", "radio"];
  const score = (node: Candidate) => words(node.name).reduce((sum, word) => sum + Number(hints.includes(word)), 0);
  return nodes.filter(node => roles.includes(node.role)).sort((a, b) => score(b) - score(a)).slice(0, 3);
}

function linkedCheck(action: Action) {
  const check = actionExpectation(action);
  return !!(action.target && "selector" in action.target && (check?.fieldValue?.selector ?? check?.selector) === action.target.selector);
}

function replaceTarget(action: Action, target: NonNullable<Action["target"]>) {
  if (linkedCheck(action)) {
    if (!("selector" in target)) throw new Error("Resultatkontrollen behöver en CSS-väljare.");
    const check = actionExpectation(action)!;
    if (check.fieldValue) check.fieldValue.selector = target.selector;
    else check.selector = target.selector;
    if (action.expect) action.expect = check;
    else action.args!.expect = check;
  }
  action.target = action.target?.frameId === 0 ? { ...target, frameId: 0 } : target;
}

/** One bounded set of review tickets per MCP session. The panel cannot supply
 * arbitrary actions or targets. An accepted edit never dispatches the recipe. */
export class RecipeRepairs {
  private suggestions: Suggestion[] = [];
  constructor(private recipes: RecipeStore<Recipe>, private call: RunDeps["call"]) {}

  async suggest(name: string, revision: string, index: number, tabId: number): Promise<RepairSuggestion[]> {
    this.suggestions = [];
    const recipe = this.recipes.load()[name];
    if (!recipe || fingerprint(recipe) !== revision) throw new Error("Receptet har ändrats. Förhandsgranska igen.");
    const action = actionsOf(recipe)[index - 1];
    if (!action || !repairable(action) || (action.args?.tabId !== undefined && action.args.tabId !== tabId))
      throw new Error("Steget saknar ett fast mål i den valda fliken.");
    let stale = false;
    try { await this.call("resolve_target", { tabId, target: action.target }, 1500); }
    catch (error) {
      if (!(error instanceof Error && /resolve_target: (?:no visible match|ambiguous)/.test(error.message)))
        throw new Error("Kunde inte kontrollera det gamla målet i fliken. Inget ändrades.");
      stale = true;
    }
    if (!stale) throw new Error("Det nuvarande målet hittades redan på sidan. Inget ändrades.");
    const nodes = await this.call("resolve_target", { tabId, recipeCandidates: true }, 2000) as Candidate[];
    if (!Array.isArray(nodes)) throw new Error("Ladda om tillägget för att söka efter nya mål.");
    const suggestions: Suggestion[] = [];
    const result: RepairSuggestion[] = [];
    for (const identity of rankedCandidates(action, nodes)) {
      try {
        const { recordingTarget: descriptor } = await this.call("resolve_target", { tabId, describeRef: identity.ref,
          documentId: identity.documentId }, 1500) as { recordingTarget: RecordingTarget };
        const target = descriptor.target;
        if (!target || /\{\{|data-ccmcp-ref|ref_\d{50}/.test(JSON.stringify(target))) continue;
        if (linkedCheck(action) && !("selector" in target)) continue;
        const value = action.args?.value as { $param?: string } | undefined;
        if (descriptor.sensitive && (!value?.$param || !isSecretParameter(value.$param))) continue;
        const id = randomUUID();
        suggestions.push({ id, name, revision, index, tabId, target, identity, expires: Date.now() + 120_000 });
        result.push({ id, label: `${identity.role} · ${identity.name}`.slice(0, 200), target: targetLabel(target), updateCheck: linkedCheck(action) });
      } catch { /* A candidate without a proven portable target is not offered. */ }
    }
    if (!result.length) throw new Error("Inget entydigt nytt mål hittades. Öppna sidan där steget ska utföras och granska igen.");
    this.suggestions = suggestions;
    return result;
  }

  async apply(id: string) {
    const suggestion = this.suggestions.find(item => item.id === id);
    this.suggestions = [];
    if (!suggestion || suggestion.expires < Date.now()) throw new Error("Förslaget är inaktuellt. Sök efter målet igen.");
    const { name, revision, index, target, identity, tabId } = suggestion;
    const match = await this.call("resolve_target", { tabId, target }, 2500) as Candidate;
    if (match.ref !== identity.ref || match.documentId !== identity.documentId || match.name !== identity.name || match.role !== identity.role)
      throw new Error("Målet har ändrats under granskningen. Inget sparades.");
    const { recordingTarget: fresh } = await this.call("resolve_target", { tabId, describeRef: match.ref,
      documentId: match.documentId }, 2500) as { recordingTarget: RecordingTarget };
    if (!fresh?.target || fingerprint(fresh.target) !== fingerprint(target)) throw new Error("Målet har ändrats. Sök igen.");
    await this.recipes.update(name, current => {
      if (!current || fingerprint(current) !== revision) throw new Error("Receptet har ändrats. Förhandsgranska igen.");
      const action = actionsOf(current)[index - 1];
      const value = action.args?.value as { $param?: string } | undefined;
      if (fresh.sensitive && (!value?.$param || !isSecretParameter(value.$param))) throw new Error("Det nya fältet är känsligt. Inget sparades.");
      replaceTarget(action, target);
      return current;
    });
    return { name, index };
  }
}
