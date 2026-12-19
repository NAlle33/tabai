import { randomUUID } from 'node:crypto';
import * as z from 'zod';
import { assistantWatchCadenceSchema, assistantWatchQuietSchema, assistantWatchSelectionSchema, type AssistantWatch, type AssistantWatchSelection } from '../shared/assistant-services';
import { assistantWatchCondition, assistantWatchNumber, assistantWatchPage } from '../shared/assistant-watch-selection';
import type { AssistantChatMessage } from '../shared/assistant-chat';
import { uuidSchema } from '../shared/stable-schemas';
import { assistantDuplicateNotice } from './assistant-chat';
import type { AssistantWatches, AssistantWatchIntent } from './assistant-watches';

const draftSchema = z.object({
  title: z.string().trim().min(1).max(120), url: z.string().url().max(2000), selection: assistantWatchSelectionSchema,
  cadence: assistantWatchCadenceSchema,
}).strict();

function read<T>(schema: z.ZodType<T>, input: string, message: string): T {
  try { return schema.parse(JSON.parse(input)); } catch { throw new Error(message); }
}

/** Panel actions only. The agent cannot create a selection, activate it, or execute a trial. */
export async function assistantWatchCommand(
  input: Record<string, string>, watches: AssistantWatches, now: Date, model: string,
  messages: readonly AssistantChatMessage[], validate: (intent: AssistantWatchIntent) => void, runTrial: (watch: AssistantWatch) => Promise<void>,
): Promise<void> {
  if (input.action === 'watch-quiet') {
    await watches.setQuiet(input.quiet === 'off' ? undefined : read(assistantWatchQuietSchema, input.quiet, 'Välj olika start- och sluttider för tysta timmar.'));
    return;
  }
  if (model !== input.model) throw new Error('Modellen för bevakningar har ändrats. Kontrollera kostnaden och försök igen.');
  if (input.action === 'watch-schedule') {
    const cadence = read(assistantWatchCadenceSchema, input.cadence, 'Kontrollera veckodagar och tider.');
    await watches.update(uuidSchema.parse(input.watchId), watch => {
      if (JSON.stringify(watch.cadence) !== input.before) throw new Error('Schemat har ändrats. Öppna tidsvalet igen.');
      watch.cadence = cadence;
      watch.scheduleChangedAt = now.toISOString();
    });
    return;
  }
  let intent: AssistantWatchIntent, selection: AssistantWatchSelection | undefined;
  if (input.action === 'watch-trial' && input.cardId) {
    const card = messages.find(message => message.card?.id === input.cardId)?.card;
    if (card?.status !== 'pending' || card.intent.kind !== 'watch') throw new Error('Kortet är redan hanterat eller finns inte längre.');
    intent = card.intent;
  } else {
    if (input.action !== 'watch-selection' && input.action !== 'watch-trial') throw new Error('Okänd bevakningsåtgärd.');
    const draft = read(draftSchema, input.draft, 'Kontrollera markeringen, villkoret och schemat.');
    selection = draft.selection;
    if ('initial' in selection) {
      const parsed = assistantWatchNumber(selection.text);
      if (!parsed || parsed.amount !== selection.initial.amount || (selection.kind === 'price' && parsed.amount < 0))
        throw new Error('Markera ett entydigt värde på sidan.');
    }
    intent = { kind: 'watch', title: draft.title, target: { url: assistantWatchPage(draft.url) }, condition: assistantWatchCondition(selection), cadence: draft.cadence };
  }
  validate(intent);
  const duplicate = assistantDuplicateNotice(intent, watches.list);
  if (duplicate) throw new Error(duplicate);
  if (input.action === 'watch-trial') {
    const { kind: _kind, ...fields } = intent;
    await runTrial({ id: randomUUID(), ...fields, ...(selection ? { selection } : {}), enabled: false, createdAt: now.toISOString() });
    return;
  }
  await watches.create(intent, undefined, now, selection);
}
