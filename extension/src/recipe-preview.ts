import type { PanelCommand } from "../../shared/control-panel";
import type { RepairSuggestion, WorkflowPreview } from "../../shared/workflow-preview";
import { node } from "./panel-views";

type Request = <T>(command: PanelCommand) => Promise<T>;
type Preview = Extract<PanelCommand, { action: "preview" }>;
const checks: Record<string, string> = { url: "sidans adress", text: "text på sidan", selector: "elementets tillstånd", fieldValue: "fältets värde", predicate: "JavaScript-villkor" };

export function createRecipePreview(root: HTMLElement, request: Request, update: () => void) {
  let generation = 0, pending = false;
  let revision: string | undefined;
  function clear() {
    generation++;
    revision = undefined;
    pending = false;
    root.replaceChildren();
    root.hidden = true;
  }
  async function perform(task: (valid: () => boolean) => Promise<void>) {
    if (pending) return;
    const at = generation;
    pending = true;
    update();
    try { await task(() => at === generation); }
    catch (error) {
      if (at === generation) root.replaceChildren(node("p", String(error), "notice error"));
    } finally {
      if (at === generation) { pending = false; update(); }
    }
  }
  function show(command: Preview) {
    clear();
    root.hidden = false;
    root.append(node("p", "Kontrollerar receptets steg…", "muted"));
    return perform(async valid => {
      const result = await request<WorkflowPreview>(command);
      if (!valid()) return;
      revision = result.revision;
      const list = node("ol", "", "steps");
      const feedback = node("div");
      for (const step of result.steps) {
        const row = node("li", [step.tool, step.action, step.site, step.target].filter(Boolean).join(" · "));
        const details = [step.skipped && "Redan verifierat", step.tabId !== undefined && `Flik ${step.tabId}`,
          step.check && `Kontroll av ${checks[step.check]}`].filter(Boolean);
        if (details.length) row.append(node("span", details.join(" · "), "step-detail"));
        if (step.repairable && step.tabId !== undefined) {
          const suggest = node("button", "Sök nytt mål");
          suggest.type = "button";
          suggest.onclick = () => void perform(async current => {
            feedback.replaceChildren(node("p", "Kontrollerar målet på den öppna sidan…", "muted"));
            const candidates = await request<RepairSuggestion[]>({ action: "recipe-suggest", sessionId: command.sessionId,
              name: command.name, tabId: step.tabId!, index: step.index, revision: result.revision });
            if (!current()) return;
            feedback.replaceChildren(node("h4", `Granska steg ${step.index}`), node("p", `Gammalt mål · ${step.target}`),
              node("p", "Kontrollera att rätt sida är öppen. Förslagen bygger på sidans egna etiketter. Inget steg körs när du sparar.", "muted"));
            for (const candidate of candidates) {
              const apply = node("button", "Godkänn och spara målet");
              apply.type = "button";
              apply.onclick = () => void perform(async stillCurrent => {
                await request({ action: "recipe-apply", sessionId: command.sessionId, suggestionId: candidate.id });
                if (!stillCurrent()) return;
                revision = undefined;
                root.replaceChildren(node("p", "Målet är sparat. Inget steg har körts. Förhandsgranska receptet igen.", "notice"));
              });
              feedback.append(node("p", `${candidate.label} · ${candidate.target}`));
              if (candidate.updateCheck) feedback.append(node("p", "Även stegets kontroll får den nya väljaren.", "muted"));
              feedback.append(apply);
            }
            feedback.scrollIntoView({ block: "nearest" });
          });
          row.append(suggest);
        }
        list.append(row);
      }
      root.replaceChildren(node("h4", "Förhandsgranskning"), node("p", "Stegen är validerade. Inget har körts. Mål och resultat kontrolleras på sidan vid körning.", "muted"), list, feedback);
    });
  }
  return { show, clear, get pending() { return pending; }, get revision() { return revision; } };
}
