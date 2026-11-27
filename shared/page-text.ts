export const PAGE_TEXT_CHUNK = 12_000;

type PageTextArgs = { offset?: unknown; limit?: unknown; documentId?: unknown; expectedUrl?: unknown };
export type PageTextRequest = { offset: number; limit: number; documentId?: string; expectedUrl?: string };
export type PageTextChunk = { text: string; offset: number; totalChars: number; nextOffset?: number; title: string; url: string; documentId: string };

/** With only tabId, older clients receive the original { text } reply. */
export function pageTextRequest(args: PageTextArgs): PageTextRequest | undefined {
  if (args.offset === undefined && args.limit === undefined && args.documentId === undefined && args.expectedUrl === undefined) return undefined;
  const { offset = 0, limit = PAGE_TEXT_CHUNK, documentId, expectedUrl } = args;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
      typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_TEXT_CHUNK) throw new Error('Invalid page text offset or limit.');
  if (documentId !== undefined && (typeof documentId !== 'string' || !documentId) ||
      expectedUrl !== undefined && (typeof expectedUrl !== 'string' || !expectedUrl)) throw new Error('Invalid page text documentId or expectedUrl.');
  if (offset > 0 && (!documentId || !expectedUrl)) throw new Error('Continue with the documentId and expectedUrl from the previous page text read.');
  return { offset, limit, ...(documentId === undefined ? {} : { documentId }), ...(expectedUrl === undefined ? {} : { expectedUrl }) };
}

/** An old server or extension can silently ignore the new arguments and return the entire page. */
export function checkedPageTextChunk(value: unknown, request: PageTextRequest): PageTextChunk {
  const chunk = value as Partial<PageTextChunk> | null;
  if (!chunk || typeof chunk.documentId !== 'string' || !chunk.documentId || typeof chunk.url !== 'string' || !chunk.url ||
      typeof chunk.title !== 'string' || chunk.title.length > 300 || typeof chunk.text !== 'string' || chunk.offset !== request.offset || typeof chunk.totalChars !== 'number' ||
      !Number.isSafeInteger(chunk.totalChars) || chunk.totalChars < 0 ||
      chunk.text.length !== Math.max(0, Math.min(request.limit, chunk.totalChars - request.offset))) {
    throw new Error('Document-bound page text is unavailable. Reload the Tabai extension and restart the MCP server.');
  }
  if (request.documentId !== undefined && chunk.documentId !== request.documentId ||
      request.expectedUrl !== undefined && chunk.url !== request.expectedUrl) throw new Error('Page document or address changed. Read from offset 0 again.');
  const { text, title, url, documentId, offset, totalChars } = chunk;
  const end = offset + text.length;
  return { text, title, url, documentId, offset, totalChars, ...(end < totalChars ? { nextOffset: end } : {}) };
}
