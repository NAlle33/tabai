import * as z from "zod";

export const browserStartTools = {
  tabs_context_mcp: {
    title: "Get MCP tab context",
    description:
      "Get the tab IDs in the MCP-owned tab group. CALL THIS FIRST in a session. Pass createIfEmpty=true to create a background window + tab group without taking focus if none exists yet. An explicit createWindowId instead creates a new owned tab/group in that existing normal window; it never adopts user tabs or moves an existing group. Tools address tabs by tabId; switching is unnecessary for ordinary background work. Use tab_switch with bringToFront=true only when showing the window is needed. Only tabs in this group can be controlled by the other tools.",
    inputSchema: {
      createIfEmpty: z
        .boolean()
        .optional()
        .describe("Create a background window + MCP tab group if none exists"),
      createWindowId: z.number().int().nonnegative().optional()
        .describe("Create the new owned group in this existing Chrome window. Requires createIfEmpty; never adopts existing tabs or moves a live group."),
      incognito: z.boolean().optional()
        .describe("Create the new group in a separate background incognito window, without the user's normal sign-ins. Requires createIfEmpty and the user's \"Allow in Incognito\" setting for Tabai (otherwise INCOGNITO_UNAVAILABLE); cannot be combined with createWindowId."),
    },
  },
  navigate: {
    title: "Navigate a tab",
    description:
      'Navigate a tab to a URL (defaults to https:// if no scheme). Use "back" or "forward" to traverse one adjacent history entry, including entries created by tool clicks or pushState; history traversal uses the debugger tier. Waits for page load and, by default, network idle.',
    inputSchema: {
      url: z
        .string()
        .describe('URL to load, or "back" / "forward" for history'),
      tabId: z.number().describe("Target tab ID (must be in the MCP group)"),
      waitUntil: z
        .enum(["load", "networkIdle"])
        .optional()
        .describe("When to consider navigation done (default networkIdle)"),
    },
  },
  read_page: {
    title: "Read page elements",
    description:
      "List elements on the page as `[ref_N] role \"name\"` lines. Each opaque ref identifies the original node in its document and can be passed unchanged to form_input or computer (ref). Stale or duplicated refs fail; read again after navigation or node replacement. Default filter 'interactive' (buttons/links/inputs); use 'all' for a broader dump. Refs come from the most recent read_page/find call.",
    inputSchema: {
      tabId: z.number().describe("Target tab ID (must be in the MCP group)"),
      filter: z
        .enum(["interactive", "all"])
        .optional()
        .describe("interactive (default) or all"),
      maxResults: z.number().int().min(1).max(1000).optional().describe("Max elements (default 200, max 1000)"),
      maxChars: z.number().int().min(100).max(100_000).optional().describe("Max output chars (default 12000)"),
      compact: z.boolean().optional().describe("Prioritize useful content, deduplicate text and retain actionable refs"),
      frameId: z.number().int().nonnegative().optional().describe("Compact mode: limit to a frame"),
    },
  },
};
