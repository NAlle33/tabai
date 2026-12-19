import { BUILD_ID } from "../../shared/build-info";
import { compareVersions, PROTOCOL_VERSION } from "../../shared/protocol";
import type { PanelSession } from "../../shared/control-panel";
import type { BrokerInfo, PanelDiagnostics } from "../../shared/diagnostics";
import { node } from "./panel-views";

export interface CompatibilityState {
  brokerConnected: boolean;
  broker?: BrokerInfo;
  session?: PanelSession;
  diagnostics?: PanelDiagnostics;
  snapshotReceived: boolean;
  localVersion: string;
}

const release = (value?: string) => value && /^\d+(?:\.\d+){2,3}$/.test(value) ? value : undefined;
const build = (value?: string) => value && /^sha256:[0-9a-f]{64}$/.test(value) ? value : undefined;

/** Missing metadata, a failed probe, or a stale panel cannot establish parity. */
export function assessCompatibility(state: CompatibilityState) {
  const { broker, session, diagnostics, brokerConnected, snapshotReceived } = state;
  const extension = release(diagnostics?.extensionVersion), local = release(state.localVersion);
  const server = release(diagnostics?.serverVersion ?? session?.version);
  const brokerVersion = release(broker?.version);
  const ids = [build(BUILD_ID), build(diagnostics?.extensionBuildId), build(broker?.buildId),
    build(diagnostics?.brokerBuildId), build(diagnostics?.serverBuildId)];
  const versions = [extension, local, server, brokerVersion];
  const minimum = release(diagnostics?.minimumExtensionVersion);
  const differs = (values: Array<string | undefined>) => new Set(values.filter(Boolean)).size > 1;
  if (session && !session.supported || broker && broker.protocol !== PROTOCOL_VERSION)
    return { status: "incompatible", text: "Panelstödet är för gammalt eller har fel protokoll. Uppdatera brokern och starta om MCP-servern." };
  if (minimum && extension && compareVersions(extension, minimum) < 0)
    return { status: "incompatible", text: `MCP-servern behöver tillägg ${minimum} eller senare. Uppdatera och ladda om tillägget.` };
  if (diagnostics?.buildMismatch || differs(ids) || differs(versions))
    return { status: "mismatch", text: "Olika versioner eller byggen körs. Ladda om tillägget och starta om brokern och MCP-servern från samma bygge när sessionerna är lediga." };
  if (!brokerConnected || !session || !snapshotReceived || !diagnostics?.available || !minimum || ids.some(id => !id) || versions.some(version => !version))
    return { status: "unknown", text: !brokerConnected ? "Anslutningen till brokern saknas. Kompatibiliteten kan inte kontrolleras."
      : !session ? "Välj en ansluten MCP-session för att kontrollera hela anslutningen."
      : "Kompatibiliteten är okänd. Uppdatera komponenter som saknar bygginformation och kontrollera anslutningen igen." };
  return { status: "matching", text: "Alla tre komponenterna har samma version och bygge." };
}

export function renderCompatibility(root: HTMLElement, state: CompatibilityState) {
  const { session, diagnostics, brokerConnected, broker, snapshotReceived } = state;
  const verdict = assessCompatibility(state);
  const rows = [
    ["Chrome-tillägg", diagnostics?.extensionVersion ?? state.localVersion, diagnostics?.extensionBuildId ?? BUILD_ID,
      diagnostics?.extensionBuildId ? "Svarar" : "Panelen är öppen"],
    ["Broker", broker?.version, broker?.buildId ?? diagnostics?.brokerBuildId, brokerConnected ? "Ansluten" : "Ingen kontakt"],
    ["MCP-server", diagnostics?.serverVersion ?? session?.version, diagnostics?.serverBuildId,
      !session ? "Ingen session" : !session.supported ? "Äldre panelstöd" : snapshotReceived ? "Ansluten" : "Svar saknas"],
  ];
  const key = JSON.stringify([rows, verdict]);
  if (root.dataset.key === key) return;
  root.dataset.key = key;
  root.dataset.compatibility = verdict.status;
  const list = node("dl");
  for (const [label, version, id, status] of rows) {
    const detail = node("dd", `${status} · ${release(version) ?? "okänd version"}`);
    const value = build(id);
    const identity = node("span", value ? `Bygge ${value.slice(7, 19)}` : "Okänt bygge", "muted");
    if (value) identity.title = value;
    detail.append(identity);
    list.append(node("dt", label), detail);
  }
  const decision = node("p", verdict.text, ["mismatch", "incompatible"].includes(verdict.status) ? "notice error" : "notice");
  decision.setAttribute("role", "status");
  root.replaceChildren(node("h3", "Anslutning och kompatibilitet"), decision, list);
}
