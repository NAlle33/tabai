import type { PanelCommand } from "../../shared/control-panel";
import type { RecordingStatus } from "../../shared/recipe-recording";

/** The gesture stream belongs to the panel that requested it. Wait for the
 * page's stop acknowledgement and all earlier events before unlocking review. */
export function manualRecorder(sessionId: string, tabId: number, recordingId: string,
  request: <T>(command: PanelCommand) => Promise<T>, failed: () => void) {
  const port = chrome.runtime.connect({ name: "recipe-manual" });
  let active = true, count = 0, pending = Promise.resolve();
  let resolveReady: () => void, resolveStopped: () => void;
  let rejectReady: (error: Error) => void, rejectStopped: ((error: Error) => void) | undefined;
  const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const heartbeat = setInterval(() => {
    try { port.postMessage("ping"); } catch { fail(); }
  }, 15_000);
  let deadline = setTimeout(fail, 7000);
  function close() {
    if (!active) return;
    active = false;
    clearTimeout(deadline);
    clearInterval(heartbeat);
    port.disconnect();
    const error = new Error("Kontakten med inspelningsfliken bröts. Kasta utkastet och börja om på en vanlig webbsida.");
    rejectReady(error);
    rejectStopped?.(error);
  }
  function fail() {
    if (!active) return;
    close();
    failed();
  }
  port.onDisconnect.addListener(fail);
  port.onMessage.addListener(message => {
    if (!active) return;
    if (message.type === "ready") { clearTimeout(deadline); resolveReady(); }
    if (message.type === "gesture") {
      const sequence = ++count;
      pending = pending.then(async () => {
        if (!active) return;
        const status = await request<RecordingStatus>({ action: "recording-gesture", sessionId, recordingId, tabId, sequence, gesture: message.gesture });
        if (status.state !== "recording") fail();
      }).catch(fail);
    }
    if (message.type === "stopped") resolveStopped();
  });
  port.postMessage({ sessionId, tabId });
  return { recordingId, ready, close, async finish() {
    if (!active) throw new Error("Inspelningen avbröts. Kasta utkastet och börja om.");
    deadline = setTimeout(fail, 8000);
    await new Promise<void>((resolve, reject) => {
      resolveStopped = resolve; rejectStopped = reject;
      port.postMessage("stop");
    });
    await pending;
    if (!active) throw new Error("Ett steg kunde inte bekräftas. Kasta utkastet och börja om.");
    close();
    return count;
  } };
}
