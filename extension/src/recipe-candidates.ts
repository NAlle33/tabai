import { assertTabInGroup, sessionOf } from "./tab-group-helpers";
import { snapshot } from "./perception-snapshots";

/** The repair picker needs identities and labels only. Page values and the
 * compact text listing stay in the extension. */
export async function recipeCandidates(args: { tabId: number }) {
  const sessionId = sessionOf(args);
  await assertTabInGroup(sessionId, args.tabId);
  const page = await snapshot(sessionId, { tabId: args.tabId, frameId: 0 }, "interactive");
  return page.nodes.filter(node => !node.disabled).map(({ ref, documentId, name, role }) => ({ ref, documentId, name, role }));
}
