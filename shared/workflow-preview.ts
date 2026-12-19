import type { Action } from "./workflow-schema";

/** Text suitable for preview. It never contains bound parameters, script bodies,
 * input values, filenames or full navigation URLs. */
export interface WorkflowPreview {
  revision: string;
  steps: Array<{
    index: number;
    tool: string;
    action?: string;
    tabId?: number;
    target?: string;
    site?: string;
    check?: string;
    repairable: boolean;
    skipped: boolean;
  }>;
}

export interface RepairSuggestion {
  id: string;
  target: string;
  label: string;
  updateCheck: boolean;
}

export function targetLabel(target: NonNullable<Action["target"]>): string {
  return ("selector" in target ? target.selector : `${target.role} “${target.name}”`).slice(0, 500);
}
