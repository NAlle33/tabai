import { manualGestureSchema } from "../../shared/recipe-recording";
import { executeScript } from "./diagnostics";
import { isPanelSender } from "./panel-access";
import { assertTabInGroup } from "./tab-group-helpers";

/** Serialized into a single owned top-level document in the isolated world.
 * There is no key listener or value read, even for apparently ordinary fields. */
function listenForGestures(channel: string) {
  const port = chrome.runtime.connect({ name: channel });
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const emit = (kind: string, element: Element) => {
    let selector = "";
    for (const key of ["id", "data-testid", "data-test", "name"]) {
      const value = element.getAttribute(key);
      if (!value || value.length > 120 || /data-ccmcp-ref|ref_\d{50}|\{\{/.test(value)) continue;
      const css = key === "id" ? `#${CSS.escape(value)}` : `${element.localName}[${key}="${CSS.escape(value)}"]`;
      if (css.length <= 500 && document.querySelectorAll(css).length === 1 && document.querySelector(css) === element) {
        selector = css;
        break;
      }
    }
    // Structural selectors cover ordinary unlabeled buttons. They are always
    // exposed for review, never played back by the recorder.
    if (!selector && element.getRootNode() === document) {
      let path = "";
      for (let node: Element | null = element; node && path.length < 450; node = node.parentElement) {
        const parent: Element | null = node.parentElement;
        const segment = parent ? `${node.localName}:nth-child(${Array.prototype.indexOf.call(parent.children, node) + 1})` : "html";
        path = path ? `${segment}>${path}` : segment;
        if (document.querySelectorAll(path).length === 1 && document.querySelector(path) === element) { selector = path; break; }
      }
    }
    port.postMessage({ kind: selector ? kind : "unsupported", selector: selector || "unknown", at: Date.now() });
  };
  document.addEventListener("click", event => {
    if (!event.isTrusted || event.button !== 0) return;
    const source = event.composedPath()[0];
    if (!(source instanceof Element)) return;
    const target = source.closest('button,a[href],input[type="submit"],input[type="button"],input[type="reset"],[role="button"],[role="link"],[role="tab"],[role="menuitem"],[onclick]');
    if (!target || target.matches("input:not([type=submit],[type=button],[type=reset]),select,textarea")) return;
    emit(event.altKey || event.shiftKey || event.ctrlKey || event.metaKey ? "unsupported" : "click", target);
  }, options);
  document.addEventListener("change", event => {
    if (!event.isTrusted) return;
    const target = event.composedPath()[0];
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return;
    const sensitive = /password|one-time-code|cc-|cvv|cvc|secret|pass|otp|pin|token|kortnummer/i.test(
      [target.type, target.autocomplete, target.id, target.name].join(" "));
    const kind = target.matches("input[type=file],select[multiple]") ? "unsupported"
      : target.matches("input[type=checkbox],input[type=radio]") ? "toggle"
      : sensitive ? "secret" : target instanceof HTMLSelectElement ? "select" : "text";
    emit(kind, target);
  }, options);
  port.onDisconnect.addListener(() => controller.abort());
  port.onMessage.addListener(message => {
    if (message === "stop") { controller.abort(); port.postMessage("stopped"); }
  });
}

type Port = chrome.runtime.Port;
interface Capture {
  sessionId: string; tabId: number; channel: string; panel: Port; page?: Port;
  pending: Promise<void>; muted: number; stopping: boolean; installed?: string;
}
const captures = new Map<string, Capture>();
function close(capture: Capture) {
  if (captures.get(capture.sessionId) !== capture) return;
  captures.delete(capture.sessionId);
  capture.page?.disconnect();
  capture.panel.disconnect();
}

export function forgetManualRecording(sessionId: string) {
  const capture = captures.get(sessionId);
  if (capture) close(capture);
}

// CDP clicks are trusted page events too. Their logical action is already
// recorded in the server. Never add a second step for the same dispatch.
export async function duringAgentInput<T>(sessionId: string, tool: string, args: Record<string, unknown>, run: () => Promise<T>) {
  const capture = captures.get(sessionId);
  if (!capture || capture.tabId !== args.tabId || !["computer", "form_input", "select_option", "fill_form"].includes(tool)
    || tool === "computer" && (args.action === "wait" || args.action === "screenshot")) return run();
  capture.muted++;
  try { return await run(); }
  finally { capture.muted--; }
}

async function install(capture: Capture) {
  const { sessionId, tabId } = capture;
  const tab = await assertTabInGroup(sessionId, tabId);
  if (captures.get(sessionId) !== capture || capture.stopping) return;
  if (!/^https?:/.test(tab.url ?? "")) throw new Error("Unsupported recording document");
  const [document] = await executeScript({ target: { tabId, frameIds: [0] }, world: "ISOLATED",
    func: listenForGestures, args: [capture.channel] });
  if (!document?.documentId) throw new Error("No recording document");
  await assertTabInGroup(sessionId, tabId);
  capture.installed = document.documentId;
}

function pageConnected(capture: Capture, page: Port) {
  const sender = page.sender;
  if (sender?.id !== chrome.runtime.id || sender.tab?.id !== capture.tabId || sender.frameId !== 0 || !sender.documentId || capture.stopping) {
    page.disconnect();
    return;
  }
  capture.page?.disconnect();
  capture.page = page;
  page.onDisconnect.addListener(() => {
    if (capture.page === page) capture.page = undefined;
  });
  page.onMessage.addListener(message => {
    if (capture.page !== page || capture.muted && message !== "stopped") return;
    capture.pending = capture.pending.then(async () => {
      await assertTabInGroup(capture.sessionId, capture.tabId);
      if (captures.get(capture.sessionId) !== capture) return;
      if (message === "stopped" && capture.stopping) capture.panel.postMessage({ type: "stopped" });
      else capture.panel.postMessage({ type: "gesture", gesture: manualGestureSchema.parse(message) });
    }).catch(() => close(capture));
  });
  capture.pending = capture.pending.then(() => {
    if (capture.installed !== sender.documentId) throw new Error("Changed document");
    capture.panel.postMessage({ type: "ready" });
  }).catch(() => close(capture));
}

chrome.runtime.onConnect?.addListener(port => {
  if (port.name.startsWith("recipe-events:")) {
    const capture = [...captures.values()].find(item => item.channel === port.name);
    if (capture) pageConnected(capture, port);
    else port.disconnect();
    return;
  }
  if (port.name !== "recipe-manual" || !port.sender || !isPanelSender(port.sender)) return;
  let capture: Capture | undefined;
  port.onDisconnect.addListener(() => { if (capture) close(capture); });
  port.onMessage.addListener(message => {
    if (capture) {
      if (message === "stop" && !capture.stopping) {
        capture.stopping = true;
        if (capture.page) capture.page.postMessage("stop");
        else close(capture);
      }
      return;
    }
    const { sessionId, tabId } = message;
    if (!/^[0-9a-f]{16}$/.test(sessionId) || !Number.isSafeInteger(tabId) || tabId < 0 || captures.has(sessionId)) {
      port.disconnect(); return;
    }
    const current: Capture = { sessionId, tabId, channel: `recipe-events:${crypto.randomUUID()}`, muted: 0,
      stopping: false, panel: port, pending: Promise.resolve() };
    capture = current;
    captures.set(sessionId, current);
    current.pending = install(current).catch(() => close(current));
  });
});

chrome.tabs.onRemoved.addListener(tabId => {
  for (const capture of captures.values()) if (capture.tabId === tabId) close(capture);
});
chrome.tabs.onUpdated.addListener((tabId, changes) => {
  for (const capture of captures.values()) {
    if (capture.tabId !== tabId || capture.stopping) continue;
    if ("groupId" in changes) void assertTabInGroup(capture.sessionId, tabId).catch(() => close(capture));
    if (changes.status === "complete" && !capture.page) {
      capture.pending = capture.pending.then(() => install(capture)).catch(() => close(capture));
    }
  }
});
