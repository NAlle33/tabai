import { assistantChatModelLabel, assistantChatModels, type AssistantChatView } from '../../shared/assistant-chat';
import { node } from './module-views';
import { button } from './assistant-controls';
import { assistantPrivacy } from './assistant-chat-settings';

/** A local recommendation only. No draft or preferences are sent to a provider. */
export function recommendChatModel(view: AssistantChatView, draft: string, priority: string, complexity: string) {
  const local = priority === 'private' || priority === 'cost' || priority === 'auto' &&
    (view.model.startsWith('local:') || view.context || view.fileDrafts?.length || /personnummer|privat|känslig|sekretess|konfidentiell|hemlig/i.test(draft));
  const advanced = complexity === 'advanced' || complexity === 'auto' && (draft.length > 800 || /jämför|analysera|utred|planera|flera steg|granska/i.test(draft));
  const connection = (id: string) => view.connections?.find(item => item.id === id);
  const preferred = view.model.split(':')[0];
  const budget = view.budget;
  const canCharge = view.berget.configured && !view.budgetError && budget &&
    (budget.limitEur === undefined || budget.settledEur + budget.reservedEur + budget.uncertainEur < budget.limitEur);
  let id: string, reason: string;
  if (local) {
    id = assistantChatModels.find(model => model.backend === 'local')!.id;
    reason = 'Lokal inferens har ingen avgift per anrop. Webbåtkomst och uppdragens modell styrs separat. ' +
      (advanced ? 'Dela gärna upp en omfattande uppgift och kontrollera varje del.' : 'Passar för en avgränsad fråga.');
  } else {
    const providers = [...new Set([preferred, 'codex', 'claude'])].filter(name => name !== 'local' && (name !== 'berget' || canCharge) && connection(name)?.state !== 'action-required');
    const provider = providers.find(name => connection(name)?.state === 'ready') ?? providers[0];
    if (!provider) return { reason: 'Kontrollera anslutningarna innan du väljer en molnmodell.' };
    if (provider === 'berget') {
      id = assistantChatModels.find(model => model.backend === 'berget' && (advanced || model.model.includes('Mistral-Small')))?.id ?? view.model;
      reason = (advanced ? 'För arbete i flera steg.' : 'För kortare textuppgifter.') + ' Berget debiterar per anrop och budgeten kontrolleras när du skickar.';
    } else {
      id = provider === 'claude' ? advanced ? 'claude:claude-opus-5-5' : 'claude:claude-sonnet-5-5'
        : advanced ? 'codex:gpt-6.1-sol' : 'codex:gpt-6.1-terra';
      reason = (advanced ? 'För mer krävande tolkning i flera steg.' : 'För en avgränsad uppgift.') + ' Ditt abonnemang används. Exakt kostnad per svar är okänd.';
    }
  }
  const state = connection(id.split(':')[0]);
  const blocked = state?.state === 'action-required' || !!local && !state?.configured;
  const hint = blocked ? ' Kontrollera först modellen under Modeller och anslutningar.' : state?.state !== 'ready' ? ' Anslutningen är inte verifierad.' : '';
  return { id, reason: reason + hint, blocked };
}

export class AssistantChatAdvice {
  readonly element = node('details', '', 'assistant-chat-advice');
  private priority = node('select');
  private complexity = node('select');
  private text = node('p', '', 'muted');
  private use = button('', () => { if (this.choice) this.choose(this.choice); }, 'quiet');
  private choice?: string;
  constructor(private context: () => { view?: AssistantChatView; draft: string }, private choose: (id: string) => void) {
    this.element.append(node('summary', 'Hjälp mig välja modell'));
    const control = (label: string, select: HTMLSelectElement, values: string[][]) => {
      const row = node('label', label, 'field');
      for (const [value, name] of values) select.append(new Option(name, value));
      select.onchange = () => this.update();
      row.append(select); this.element.append(row);
    };
    control('Vad prioriterar du?', this.priority, [['auto', 'Utgå från mitt utkast'], ['private', 'Bara på denna dator'], ['cost', 'Ingen avgift per anrop'], ['cloud', 'Molntjänst går bra']]);
    control('Hur svår är uppgiften?', this.complexity, [['auto', 'Bedöm utkastet'], ['simple', 'Kort och enkel'], ['advanced', 'Krävande eller flera steg']]);
    this.text.setAttribute('aria-live', 'polite'); this.element.append(this.text, this.use);
    this.element.ontoggle = () => this.update();
  }
  update() {
    const { view, draft } = this.context();
    if (!view || !this.element.open) return;
    const { id, reason, blocked } = recommendChatModel(view, draft, this.priority.value, this.complexity.value);
    this.choice = id;
    this.text.textContent = id ? `${assistantChatModelLabel(id)}. ${reason} ${assistantPrivacy(id)}` : reason;
    this.use.hidden = !id || !!blocked || id === view.model;
    this.use.textContent = id ? `Välj ${assistantChatModelLabel(id)} för chatten` : '';
  }
}
