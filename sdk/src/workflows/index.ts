import type { PlakyClient } from "../client/client.js";
import { resolveSpaceAndBoard, type EntityRef } from "../resolvers/index.js";
import { asSpaceId, asBoardId, asItemId } from "../runtime/ids.js";
import { idPathSegment } from "../client/path.js";
import {
  DEFAULT_CHUNK_MAX_BYTES,
  DEFAULT_CHUNK_MAX_ITEMS,
  MAX_MATERIALIZED_BYTES,
  MAX_MATERIALIZED_ITEMS,
  PlakyMaterializationLimitError,
  iteratePagedChunks,
  readPagedChunk,
  utf8ByteLength,
  type BoundedChunk,
  type PageCursor,
} from "../runtime/chunks.js";
import { assertPagedResult, type Page } from "../runtime/pagination.js";
import {
  PlakyPartialMutationError,
  freezeMutationReceipt,
  freezeMutationReceipts,
  mutationErrorSummary,
  type MutationErrorSummary,
  type MutationPhase,
  type MutationReceipt,
  type MutationReceiptStatus,
} from "../runtime/mutations.js";
import type { ResourceRequestOverrides } from "../runtime/types.js";
import { requestFailures } from "../runtime/internal/fetcher.js";
import { PlakyApiError } from "../runtime/errors.js";
import { snapshotBody } from "./mutation-plans.js";
import type { BoardShape, ItemShape } from "../client/shapes.js";
import { createItemsCsvSchema, MaterializedCsv, PlakyCsvSchemaChangeError, renderItemsCsvChunk, type CsvSafety, type CsvSchema, type ItemExportCsvSchema } from "./internal/csv.js";

type WithIdTitle = {
  id?: number | string | undefined;
  title?: string | undefined;
  name?: string | undefined;
  boards?: WithIdTitle[] | undefined;
};

export async function workspaceMap(client: PlakyClient, options?: WorkspaceMapOptions): Promise<Array<{ id: number | string | undefined; title: string | undefined; boards: WithIdTitle[] }>> {
  const { maxItems: requestedMaxItems, maxBytes: requestedMaxBytes, ...requestOptions } = options ?? {};
  const maxItems = requestedMaxItems ?? MAX_MATERIALIZED_ITEMS;
  const maxBytes = requestedMaxBytes ?? MAX_MATERIALIZED_BYTES;
  assertNonNegativeSafeInteger(maxItems, "maxItems");
  assertNonNegativeSafeInteger(maxBytes, "maxBytes");
  const out = [];
  let count = 0;
  let bytes = 0;
  let spaceBytes = 0;
  function account(itemBytes: number) {
    if (++count > maxItems) throw new PlakyMaterializationLimitError("items", maxItems);
    bytes += itemBytes;
    if (bytes > maxBytes) throw new PlakyMaterializationLimitError("bytes", maxBytes);
  }
  for await (const space of client.spaces.iterate({ expand: ["board"] }, requestOptions)) {
    spaceBytes += utf8ByteLength(JSON.stringify(space));
    if (spaceBytes > maxBytes) throw new PlakyMaterializationLimitError("bytes", maxBytes);
    const entry = { id: space.id, title: space.title, boards: [] as WithIdTitle[] };
    account(utf8ByteLength(JSON.stringify(entry)));
    const boards = space.boards ?? (space.id === undefined ? [] : client.boards.iterate({ spaceId: space.id }, requestOptions));
    for await (const board of boards) {
      account(utf8ByteLength(JSON.stringify(board)) + (entry.boards.length ? 1 : 0));
      entry.boards.push(board);
    }
    out.push(entry);
  }
  return out;
}

export type WorkspaceMapOptions = ResourceRequestOverrides & {
  maxItems?: number | undefined;
  maxBytes?: number | undefined;
};

export type SearchItemsParams = {
  space: EntityRef;
  board: EntityRef;
  query: string;
  limit?: number | undefined;
  cursor?: PageCursor | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((scanned: number, limit: number) => void | Promise<void>) | undefined;
};

export type SearchItemsDetailedResult = {
  data: ItemShape[];
  scanned: number;
  matched: number;
  complete: boolean;
  truncated: boolean;
  continuation?: PageCursor | undefined;
  nextPage?: number | undefined;
};

export async function searchItemsDetailed(client: PlakyClient, params: SearchItemsParams): Promise<SearchItemsDetailedResult> {
  const limit = params.limit ?? 200;
  if (!Number.isFinite(limit) || !Number.isInteger(limit) || limit <= 0) {
    throw new RangeError("limit must be a finite positive integer");
  }

  const requestOptions = params.signal ? { signal: params.signal } : undefined;
  const { space, board } = await resolveSpaceAndBoard(client, { space: params.space, board: params.board }, requestOptions);
  const needle = params.query.toLowerCase();
  const data: ItemShape[] = [];
  let scanned = 0;

  let page = params.cursor?.page ?? 1;
  let index = params.cursor?.index ?? 0;
  if (!Number.isSafeInteger(page) || page <= 0 || !Number.isSafeInteger(index) || index < 0) {
    throw new RangeError("cursor must contain a positive page and non-negative index");
  }

  while (scanned < limit) {
    const response = await client.items.list({
      spaceId: asSpaceId(space.id!),
      boardId: asBoardId(board.id!),
      page,
      pageSize: 100,
    }, params.signal ? { signal: params.signal } : undefined);
    const items = response.data;
    if (index > items.length) throw new Error(`item search cursor index ${index} exceeds page ${page} length`);
    const startIndex = index;
    const pageItems = items.slice(startIndex, startIndex + limit - scanned);
    for (const item of pageItems) {
      scanned++;
      if (itemMatchesSearch(item, needle)) data.push(item);
    }
    await params.onProgress?.(scanned, limit);

    const pageIndex = startIndex + pageItems.length;
    const pageHasUnconsumedItems = pageIndex < items.length;
    if (scanned >= limit && (response.hasMore || pageHasUnconsumedItems)) {
      const continuation = pageHasUnconsumedItems ? { page, index: pageIndex } : { page: page + 1, index: 0 };
      return {
        data,
        scanned,
        matched: data.length,
        complete: false,
        truncated: true,
        continuation,
        nextPage: pageIndex >= items.length ? page + 1 : page,
      };
    }
    if (!response.hasMore) {
      return { data, scanned, matched: data.length, complete: true, truncated: false };
    }
    if (items.length === 0) {
      throw new Error(`item search page ${page} was empty while hasMore was true`);
    }
    page++;
    index = 0;
  }

  return { data, scanned, matched: data.length, complete: false, truncated: true, continuation: { page, index }, nextPage: page };
}

export async function searchItems(client: PlakyClient, params: SearchItemsParams): Promise<ItemShape[]> {
  return (await searchItemsDetailed(client, params)).data;
}

function itemMatchesSearch(item: ItemShape, needle: string): boolean {
  if ((item.title ?? "").toLowerCase().includes(needle)) return true;
  return (item.fields ?? []).some((field) => searchableScalars(field?.value).some((value) => value.toLowerCase().includes(needle)));
}

function searchableScalars(value: unknown): string[] {
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return [String(value)];
  }
  if (Array.isArray(value)) return value.flatMap(searchableScalars);
  if (value !== null && typeof value === "object") {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .flatMap((key) => searchableScalars((value as Record<string, unknown>)[key]));
  }
  return [];
}

export type BulkUpdateParams = {
  space: EntityRef;
  board: EntityRef;
  updates: Array<{ itemId: number | string; body: Record<string, unknown> }>;
  dryRun?: boolean | undefined;
  throwOnError?: boolean | undefined;
  signal?: AbortSignal | undefined;
  onProgress?: ((completed: number, total: number) => void | Promise<void>) | undefined;
};

export async function bulkUpdateItems(client: PlakyClient, options: BulkUpdateParams): Promise<readonly MutationReceipt[]> {
  const { space: spaceRef, board: boardRef, signal, dryRun, throwOnError, onProgress, updates: input } = options;
  const itemIds = validateBulkUpdates(input);
  const updates = input.map(({ body }) => {
    try {
      return { body: snapshotBody(body) };
    } catch (error) {
      return { error };
    }
  });
  const scope = {
    space: typeof spaceRef === "object" ? { ...spaceRef } : spaceRef,
    board: typeof boardRef === "object" ? { ...boardRef } : boardRef,
  };
  const { space, board } = await resolveSpaceAndBoard(client, scope, { signal, readOnly: dryRun === true });
  const spaceId = canonicalResolvedId(space.id, "space");
  const boardId = canonicalResolvedId(board.id, "board");
  const receipts = itemIds.map((itemId, index) => plannedBulkReceipt(index, { spaceId, boardId, itemId }));

  if (signal?.aborted) {
    throw partialMutation("Bulk item update was aborted before the first write.", receipts, 0, signal.reason);
  }

  for (const [index, update] of updates.entries()) {
    if (signal?.aborted) {
      throw partialMutation("Bulk item update was aborted before the next write.", receipts, index, signal.reason);
    }
    if ("error" in update) {
      receipts[index] = transitionReceipt(receipts[index]!, "failed", "preflight", mutationErrorSummary(update.error));
      if (throwOnError) throw partialMutation("Bulk item update validation failed.", receipts, index, update.error);
      await reportBulkProgress(onProgress, index, receipts);
      continue;
    }
    if (dryRun === true) {
      await reportBulkProgress(onProgress, index, receipts);
      continue;
    }
    let attempted = false;
    const options = {
      signal,
      onBeforeDispatch() {
        attempted = true;
        receipts[index] = transitionReceipt(receipts[index]!, "request-started", "request");
      },
    };
    try {
      await client.items.updateFields({
        spaceId: asSpaceId(spaceId),
        boardId: asBoardId(boardId),
        itemId: asItemId(itemIds[index]!),
        body: update.body,
      }, options);
      receipts[index] = transitionReceipt(receipts[index]!, "completed", "completed");
    } catch (err) {
      const status = (err instanceof Object ? requestFailures.get(err)?.status : undefined) ?? (err instanceof PlakyApiError ? err.status : undefined);
      const rejected = status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
      receipts[index] = transitionReceipt(
        receipts[index]!, !attempted || rejected ? "failed" : "ambiguous",
        !attempted ? "preflight" : "response", mutationErrorSummary(err),
      );
      if (throwOnError === true) {
        throw partialMutation("Bulk item update did not complete.", receipts, index, err);
      }
    }
    await reportBulkProgress(onProgress, index, receipts);
  }
  return freezeMutationReceipts(receipts);
}

function validateBulkUpdates(updates: BulkUpdateParams["updates"]): string[] {
  if (!Array.isArray(updates)) throw new TypeError("updates must be an array");
  const itemIds: string[] = [];
  for (const [index, update] of updates.entries()) {
    try {
      if (!update || typeof update !== "object") throw new TypeError(`updates[${index}] must be an object`);
      itemIds.push(idPathSegment(update.itemId));
      if (!isPlainRecord(update.body)) throw new TypeError(`updates[${index}].body must be a plain object`);
    } catch (error) {
      const summary = mutationErrorSummary(error);
      const receipts = Array.from(updates, (_, position) => {
        const itemId = itemIds[position];
        const receipt = plannedBulkReceipt(position, itemId === undefined ? {} : { itemId });
        return position === index ? transitionReceipt(receipt, "failed", "preflight", summary) : receipt;
      });
      throw partialMutation(summary.message, receipts, index, error);
    }
  }
  return itemIds;
}

function plannedBulkReceipt(index: number, targetIds: Record<string, string>): MutationReceipt {
  return freezeMutationReceipt({
    operation: "items.updateFields",
    index,
    status: "planned",
    attempted: false,
    mayHaveCommitted: false,
    phase: "preflight",
    targetIds,
  });
}

function canonicalResolvedId(value: number | string | undefined, label: string): string {
  if (value === undefined) throw new Error(`${label} resolver returned no ID`);
  return idPathSegment(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function transitionReceipt(
  receipt: MutationReceipt,
  status: MutationReceiptStatus,
  phase: MutationPhase,
  error?: MutationErrorSummary,
): MutationReceipt {
  return freezeMutationReceipt({
    operation: receipt.operation,
    index: receipt.index,
    status,
    attempted: phase !== "preflight",
    mayHaveCommitted: status === "ambiguous" || status === "request-started",
    phase,
    targetIds: receipt.targetIds,
    ...(error === undefined ? {} : { error }),
  });
}

async function reportBulkProgress(onProgress: BulkUpdateParams["onProgress"], index: number, receipts: readonly MutationReceipt[]): Promise<void> {
  try {
    await onProgress?.(index + 1, receipts.length);
  } catch (error) {
    throw partialMutation("Bulk item update progress reporting failed.", receipts, index, error);
  }
}

function partialMutation(message: string, receipts: readonly MutationReceipt[], failedIndex: number, cause: unknown): PlakyPartialMutationError {
  return new PlakyPartialMutationError(message, receipts, { cause, failedIndex });
}

export type ExportItemsParams = {
  space: EntityRef;
  board: EntityRef;
  format: "jsonl" | "csv";
  csvSafety?: CsvSafety | undefined;
  signal?: AbortSignal | undefined;
  maxItems?: number | undefined;
  maxBytes?: number | undefined;
};

export async function exportItems(client: PlakyClient, params: ExportItemsParams): Promise<string> {
  const requestOptions = params.signal ? { signal: params.signal } : undefined;
  const { space, board } = await resolveSpaceAndBoard(client, { space: params.space, board: params.board }, requestOptions);
  const maxItems = params.maxItems ?? MAX_MATERIALIZED_ITEMS;
  const maxBytes = params.maxBytes ?? MAX_MATERIALIZED_BYTES;
  assertNonNegativeSafeInteger(maxItems, "maxItems");
  assertNonNegativeSafeInteger(maxBytes, "maxBytes");
  const csv = params.format === "csv" ? new MaterializedCsv(params.csvSafety ?? "spreadsheet", maxBytes) : undefined;
  const lines: string[] = [];
  let bytes = 0;
  let count = 0;
  for await (const item of client.items.iterate({ spaceId: asSpaceId(space.id!), boardId: asBoardId(board.id!) }, requestOptions)) {
    if (++count > maxItems) throw new PlakyMaterializationLimitError("items", maxItems);
    const line = JSON.stringify(item);
    bytes += utf8ByteLength(line) + (!csv && count > 1 ? 1 : 0);
    if (bytes > maxBytes) throw new PlakyMaterializationLimitError("bytes", maxBytes);
    if (csv) csv.append(item);
    else lines.push(line);
  }
  return csv ? csv.render() : lines.join("\n");
}

export type ItemChunkParams = {
  space: EntityRef;
  board: EntityRef;
  pageSize?: number | undefined;
  maxItems?: number | undefined;
  maxBytes?: number | undefined;
  cursor?: PageCursor | undefined;
  signal?: AbortSignal | undefined;
};

export type { ItemExportCsvSchema } from "./internal/csv.js";

export type ItemExportChunk = {
  csvSchema?: ItemExportCsvSchema | undefined;
  format: "jsonl" | "csv";
  body: string;
  scanned: number;
  returned: number;
  bytes: number;
  complete: boolean;
  truncated: boolean;
  nextCursor?: PageCursor | undefined;
};

export type ItemExportChunkParams = ExportItemsParams & {
  csvSchema?: ItemExportCsvSchema | undefined;
  pageSize?: number | undefined;
  cursor?: PageCursor | undefined;
};

export async function readItemChunk(client: PlakyClient, params: ItemChunkParams): Promise<BoundedChunk<ItemShape>> {
  const requestOptions = params.signal ? { signal: params.signal } : undefined;
  const { space, board } = await resolveSpaceAndBoard(client, { space: params.space, board: params.board }, requestOptions);
  return readPagedChunk(itemPageFetcher(client, space.id!, board.id!, params.signal), {
    pageSize: params.pageSize,
    maxItems: params.maxItems,
    maxBytes: params.maxBytes,
    cursor: params.cursor,
    signal: params.signal,
  });
}

export async function* iterateItemChunks(client: PlakyClient, params: ItemChunkParams): AsyncIterableIterator<BoundedChunk<ItemShape>> {
  const requestOptions = params.signal ? { signal: params.signal } : undefined;
  const { space, board } = await resolveSpaceAndBoard(client, { space: params.space, board: params.board }, requestOptions);
  yield* iteratePagedChunks(itemPageFetcher(client, space.id!, board.id!, params.signal), {
    pageSize: params.pageSize,
    maxItems: params.maxItems,
    maxBytes: params.maxBytes,
    cursor: params.cursor,
    signal: params.signal,
  });
}

export async function readItemExportChunk(client: PlakyClient, params: ItemExportChunkParams): Promise<ItemExportChunk> {
  const requestOptions = params.signal ? { signal: params.signal } : undefined;
  const resolved = await resolveSpaceAndBoard(client, { space: params.space, board: params.board, loadBoardFields: params.format === "csv" && params.csvSchema === undefined }, requestOptions);
  const csvState = params.format === "csv" ? await createCsvExportState(client, resolved.space.id!, resolved.board.id!, resolved.board.fields, params) : undefined;
  return readResolvedExportChunk(client, resolved.space.id!, resolved.board.id!, params, params.cursor, true, csvState);
}

export async function* iterateItemExportChunks(client: PlakyClient, params: ItemExportChunkParams): AsyncIterableIterator<ItemExportChunk> {
  const requestOptions = params.signal ? { signal: params.signal } : undefined;
  const resolved = await resolveSpaceAndBoard(client, { space: params.space, board: params.board, loadBoardFields: params.format === "csv" && params.csvSchema === undefined }, requestOptions);
  const csvState = params.format === "csv" ? await createCsvExportState(client, resolved.space.id!, resolved.board.id!, resolved.board.fields, params) : undefined;
  let cursor = params.cursor;
  let first = true;
  while (true) {
    const chunk = await readResolvedExportChunk(client, resolved.space.id!, resolved.board.id!, params, cursor, first, csvState);
    yield chunk;
    if (chunk.nextCursor === undefined) return;
    cursor = chunk.nextCursor;
    first = false;
  }
}

type CsvExportState = {
  schema: CsvSchema;
  header: string;
  snapshot: ItemExportCsvSchema;
  seedPage?: Page<ItemShape> | undefined;
};

async function createCsvExportState(
  client: PlakyClient,
  spaceId: number | string,
  boardId: number | string,
  fields: BoardShape["fields"],
  params: ItemExportChunkParams,
): Promise<CsvExportState> {
  let seedPage: Page<ItemShape> | undefined;
  if (params.csvSchema === undefined) {
    const fetchPage = itemPageFetcher(client, spaceId, boardId, params.signal);
    seedPage = await fetchPage({ page: 1, pageSize: params.pageSize ?? 100 });
    assertPagedResult(seedPage, "exportItemsCsv");
  }
  const schema = createItemsCsvSchema(seedPage?.data ?? [], params.csvSchema ?? fields);
  return {
    schema,
    header: renderItemsCsvChunk([], params.csvSafety ?? "spreadsheet", schema, true),
    snapshot: Object.freeze(schema.descriptors.map(({ key, label }) => Object.freeze({ key, name: label }))),
    seedPage,
  };
}

async function readResolvedExportChunk(
  client: PlakyClient,
  spaceId: number | string,
  boardId: number | string,
  params: ItemExportChunkParams,
  cursor: PageCursor | undefined,
  includeHeader: boolean,
  csvState: CsvExportState | undefined,
): Promise<ItemExportChunk> {
  const baseFetcher = itemPageFetcher(client, spaceId, boardId, params.signal);
  const header = includeHeader && csvState ? csvState.header : "";
  const headerBytes = utf8ByteLength(header);
  const maxBytes = params.maxBytes ?? DEFAULT_CHUNK_MAX_BYTES;
  if (headerBytes > maxBytes) throw new PlakyMaterializationLimitError("bytes", maxBytes);
  const rows: string[] = [];
  const chunk = await readPagedChunk(csvState ? csvStateFetcher(baseFetcher, csvState) : baseFetcher, {
    pageSize: params.pageSize,
    maxItems: params.maxItems ?? DEFAULT_CHUNK_MAX_ITEMS,
    maxBytes: maxBytes - headerBytes,
    cursor,
    signal: params.signal,
    serialize(item, position) {
      const row = csvState
        ? renderItemsCsvChunk([item], params.csvSafety ?? "spreadsheet", csvState.schema, false, position)
        : `${JSON.stringify(item)}\n`;
      rows.push(row);
      return row;
    },
  }).catch((error: unknown) => {
    if (!(error instanceof PlakyCsvSchemaChangeError) || rows.length === 0) throw error;
    return {
      scanned: rows.length, returned: rows.length, bytes: rows.reduce((total, row) => total + utf8ByteLength(row), 0),
      complete: false, truncated: true, nextCursor: error.cursor,
    };
  });
  rows.length = chunk.returned;
  const body = chunk.returned === 0 && chunk.complete ? "" : header + rows.join("");
  return {
    format: params.format,
    body,
    scanned: chunk.scanned,
    returned: chunk.returned,
    bytes: body === "" ? 0 : headerBytes + chunk.bytes,
    complete: chunk.complete,
    truncated: chunk.truncated,
    ...(chunk.nextCursor === undefined ? {} : { nextCursor: chunk.nextCursor }),
    ...(chunk.nextCursor && csvState ? { csvSchema: csvState.snapshot } : {}),
  };
}

function csvStateFetcher(baseFetcher: ReturnType<typeof itemPageFetcher>, state: CsvExportState): ReturnType<typeof itemPageFetcher> {
  let cached: Page<ItemShape> | undefined = state.seedPage;
  return async ({ page, pageSize }) => {
    if (cached !== undefined && page === 1) {
      const pageValue = cached;
      cached = undefined;
      return pageValue;
    }
    return baseFetcher({ page, pageSize });
  };
}

function itemPageFetcher(client: PlakyClient, spaceId: number | string, boardId: number | string, signal: AbortSignal | undefined) {
  return async ({ page, pageSize }: { page: number; pageSize: number }): Promise<Page<ItemShape>> => {
    const response = await client.items.list({
      spaceId: asSpaceId(spaceId),
      boardId: asBoardId(boardId),
      page,
      pageSize,
    }, signal ? { signal } : undefined);
    return { data: response.data, hasMore: response.hasMore, raw: response };
  };
}

function assertNonNegativeSafeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative safe integer.`);
}
