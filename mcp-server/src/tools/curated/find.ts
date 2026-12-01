import { z } from "zod";
import type { EntityRef, PageCursor } from "plaky115";
import { int64Id } from "../../runtime/ids.js";
import { createProgressReporter } from "../../runtime/progress.js";
import { UsageError } from "../../server/modes.js";
import type { McpToolContext, McpToolDefinition } from "../../runtime/types.js";

const TITLE_RESOLUTION_LIMIT = 1000;

export const findTool: McpToolDefinition = {
  name: "plaky_find",
  title: "Find Plaky records",
  description: "Find spaces, boards, items, groups, users, or teams by text. Supply spaceId for boards and both spaceId and boardId for items and groups.",
  scopes: ["read"],
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: z.object({
    type: z.enum(["space", "board", "item", "group", "user", "team"]).describe("Record type to search."),
    query: z.string().min(1).describe("Case-insensitive text to match against names, titles, or user emails."),
    spaceId: z.union([z.number().int(), z.string()]).describe("Space ID or title, required for board, item, and group searches.").optional(),
    boardId: z.union([z.number().int(), z.string()]).describe("Board ID or title, required for item and group searches.").optional(),
    limit: z.number().int().positive().max(1000).describe("Maximum records to scan in this call.").optional(),
    cursor: z.strictObject({ page: z.number().int().positive(), index: z.number().int().nonnegative() }).describe("Exact page and zero-based index at which to continue.").optional(),
    includeRaw: z.boolean().describe("Include raw API payloads only when they fit the independent raw-response bound.").optional(),
  }).meta({
    allOf: [
      { if: { properties: { type: { const: "board" } } }, then: { required: ["spaceId"] } },
      { if: { properties: { type: { enum: ["item", "group"] } } }, then: { required: ["spaceId", "boardId"] } },
    ],
  }),
  outputSchema: z.looseObject({
    data: z.array(z.unknown()),
    scanned: z.number().int().nonnegative(),
    matched: z.number().int().nonnegative(),
    complete: z.boolean(),
    truncated: z.boolean(),
    continuation: z.object({ page: z.number().int().positive(), index: z.number().int().nonnegative() }).optional(),
    nextPage: z.number().int().positive().optional(),
  }),
  async handler(input, ctx) {
    const args = input as {
      type: "space" | "board" | "item" | "group" | "user" | "team";
      query: string;
      spaceId?: EntityRef;
      boardId?: EntityRef;
      limit?: number;
      cursor?: PageCursor;
      includeRaw?: boolean;
    };
    const limit = args.limit ?? 200;
    const progress = createProgressReporter(ctx.progress, limit, args.type === "item" ? "items scanned" : "records scanned");
    const byTitle = (record: { title?: string | undefined }, needle: string) => (record.title ?? "").toLowerCase().includes(needle);
    const options = { signal: ctx.signal };
    const includeRaw = args.includeRaw === true;
    if (args.type === "space") {
      const result = await scanRecords(page => ctx.client.spaces.list(page, options), args.query, limit, args.cursor, byTitle, progress);
      return ctx.respond(result, { compactKind: "space", includeRaw });
    }
    if (args.type === "user") {
      const byName = (user: SearchTarget, needle: string) => [user.name, user.email].some(text => text?.toLowerCase().includes(needle));
      const result = await scanRecords(page => ctx.client.users.list(page, options), args.query, limit, args.cursor, byName, progress);
      return ctx.respond(result, { compactKind: "user", includeRaw });
    }
    if (args.type === "team") {
      const result = await scanRecords(page => ctx.client.teams.list(page, options), args.query, limit, args.cursor, byTitle, progress);
      return ctx.respond(result, { compactKind: "team", includeRaw });
    }
    if (args.spaceId === undefined) throw new UsageError(`plaky_find: spaceId required when type=${args.type}`);
    if (args.type === "board") {
      const spaceId = await findSpaceId(ctx, args.spaceId);
      const result = await scanRecords(page => ctx.client.boards.list({ spaceId, ...page }, options),
        args.query, limit, args.cursor, byTitle, progress);
      return ctx.respond(result, { compactKind: "board", includeRaw });
    }
    if (args.boardId === undefined) throw new UsageError(`plaky_find: boardId required when type=${args.type}`);
    if (args.type === "group") {
      const scope = await findScope(ctx, args.spaceId, args.boardId);
      const result = await scanRecords(page => ctx.client.itemGroups.list({ ...scope, ...page }, options),
        args.query, limit, args.cursor, byTitle, progress);
      return ctx.respond(result, { compactKind: "itemGroup", includeRaw });
    }
    const result = await findItems(ctx, args.spaceId, args.boardId, args.query, limit, args.cursor, progress);
    return ctx.respond(result, { compactKind: "item", includeRaw });
  },
};

function matchesValue(value: unknown, needle: string): boolean {
  if (value == null) return false;
  if (typeof value === "object") return Object.values(value).some(child => matchesValue(child, needle));
  return String(value).toLowerCase().includes(needle);
}

export async function findItems(ctx: McpToolContext, space: EntityRef, board: EntityRef, query: string,
  limit: number, cursor?: PageCursor, progress?: (scanned: number) => Promise<void>) {
  const scope = await findScope(ctx, space, board);
  return scanRecords(({ page, pageSize }) => ctx.client.items.list({
    ...scope, page, pageSize,
  }, { signal: ctx.signal }), query, limit, cursor, (item, needle) =>
    (item.title ?? "").toLowerCase().includes(needle) || (item.fields ?? []).some(field => matchesValue(field.value, needle)), progress);
}

type SearchPage<T> = { data: T[]; hasMore: boolean };
type SearchTarget = {
  id?: number | string | undefined;
  title?: string | undefined;
  name?: string | undefined;
  email?: string | undefined;
};

function findSpaceId(ctx: McpToolContext, ref: EntityRef) {
  return resolveSearchId("space", ref, page => ctx.client.spaces.list(page, { signal: ctx.signal }));
}

async function findScope(ctx: McpToolContext, space: EntityRef, board: EntityRef) {
  const spaceId = await findSpaceId(ctx, space);
  const boardId = await resolveSearchId("board", board, page => ctx.client.boards.list({ spaceId, ...page }, { signal: ctx.signal }));
  return { spaceId, boardId };
}

async function resolveSearchId(
  label: string,
  ref: EntityRef,
  fetchPage: (page: { page: number; pageSize: number }) => Promise<SearchPage<SearchTarget>>,
) {
  const selector: SearchTarget = typeof ref === "object" ? ref : {};
  if (selector.id !== undefined) return int64Id.parse(selector.id);
  if (typeof ref === "number" || (typeof ref === "string" && /^\d+$/.test(ref))) return int64Id.parse(ref);
  const fields = ["title", "name", "email"] as const;
  const field = fields.find(key => selector[key] !== undefined);
  const query = field ? selector[field] : ref;
  if (typeof query !== "string" || !query) throw new UsageError(`Missing ${label} selector.`);
  const result = await scanRecords(fetchPage, query, TITLE_RESOLUTION_LIMIT, undefined, (record, needle) =>
    (field ? [field] : fields).some(key => record[key]?.toLowerCase().includes(needle)));
  if (!result.complete) throw new UsageError(`Incomplete ${label} title resolution after ${result.scanned} records. Supply its exact ID.`);
  if (result.matched !== 1) throw new UsageError(`${label} ${result.matched ? "ambiguous" : "not found"}: ${query}`);
  return int64Id.parse(result.data[0]!.id);
}

async function scanRecords<T>(
  fetchPage: (cursor: { page: number; pageSize: number }) => Promise<SearchPage<T>>,
  query: string,
  limit: number,
  cursor: PageCursor | undefined,
  matches: (value: T, needle: string) => boolean,
  progress?: (scanned: number) => Promise<void>,
): Promise<{
  data: T[];
  scanned: number;
  matched: number;
  complete: boolean;
  truncated: boolean;
  continuation?: PageCursor;
  nextPage?: number;
}> {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("limit must be a positive safe integer");
  let page = cursor?.page ?? 1;
  let index = cursor?.index ?? 0;
  if (!Number.isSafeInteger(page) || page <= 0 || !Number.isSafeInteger(index) || index < 0) {
    throw new RangeError("cursor must contain a positive page and non-negative index");
  }
  const needle = query.toLowerCase();
  const data: T[] = [];
  let scanned = 0;
  while (scanned < limit) {
    const response = await fetchPage({ page, pageSize: 100 });
    if (!Array.isArray(response.data)) throw new Error("search page data must be an array");
    if (index > response.data.length) throw new UsageError(`search cursor index ${index} exceeds page ${page} length`);
    const pageItems = response.data.slice(index, index + limit - scanned);
    for (const item of pageItems) {
      scanned++;
      if (matches(item, needle)) data.push(item);
    }
    await progress?.(scanned);
    const pageIndex = index + pageItems.length;
    if (scanned >= limit && (response.hasMore || pageIndex < response.data.length)) {
      const continuation = pageIndex === response.data.length ? { page: page + 1, index: 0 } : { page, index: pageIndex };
      return {
        data,
        scanned,
        matched: data.length,
        complete: false,
        truncated: true,
        continuation,
        nextPage: continuation.page,
      };
    }
    if (!response.hasMore) return { data, scanned, matched: data.length, complete: true, truncated: false };
    if (response.data.length === 0) throw new Error(`search page ${page} was empty while hasMore was true`);
    page++;
    index = 0;
  }
  return { data, scanned, matched: data.length, complete: false, truncated: true, continuation: { page, index }, nextPage: page };
}
