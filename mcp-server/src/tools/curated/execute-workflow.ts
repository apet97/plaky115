import { z } from "zod";
import { int64Id } from "../../runtime/ids.js";
import { compactRecord } from "../../runtime/compaction.js";
import { UsageError } from "../../server/modes.js";
import { findItems } from "./find.js";
import { workflowDefinition } from "./workflow-registry.js";
import {
  workspaceMap,
  describeFields,
  PlakyPartialMutationError,
  PlakyResponseContractError,
  readItemExportChunk,
  asSpaceId,
  asBoardId,
  asItemId,
  resolveSpaceAndBoard,
  resolveItemsInBoard,
  resolveItemGroupInBoard,
  resolveItemFileOnItem,
  normalizeUpload,
  redactRecord,
  normalizeCommentPlan,
  normalizeItemCreatePlan,
  normalizeItemFileUpdatePlan,
  normalizeItemGroupCreatePlan,
  normalizeItemGroupUpdatePlan,
  normalizeItemUpdateFieldsPlan,
  type EntityRef,
  type ItemCreateBody,
  type ItemExportCsvSchema,
} from "plaky115";
import type { McpToolContext } from "../../runtime/types.js";
import { createProgressReporter } from "../../runtime/progress.js";
import {
  buildFileUploadFormDataFromNormalized,
  resolveMaxUploadBytes,
} from "../../runtime/upload.js";

import {
  MUTATION_WORKFLOW_IDS,
  type WorkflowArguments,
  type EntityName,
  type MutationWorkflowId,
  type WorkflowId,
} from "./workflow-schemas.js";

export {
  MUTATION_WORKFLOW_IDS,
  READ_WORKFLOW_IDS,
  WORKFLOW_IDS,
  mutationPlanInputSchema,
  mutationWorkflowInputSchema,
  readWorkflowInputSchema,
} from "./workflow-schemas.js";

const EXPORT_CHUNK_BYTES = 128 * 1024;
const describedBoard = z.object({ groups: z.array(z.object({})).nullish(), fields: z.array(z.unknown()).nullish() });

export async function executeWorkflow(
  input: WorkflowArguments,
  ctx: McpToolContext,
): Promise<unknown> {
  const { workflowId, input: args, dryRun } = input;
  if (isMutationWorkflow(workflowId) && workflowDefinition(workflowId).destructive && !ctx.scopes.has("destructive")) {
    throw new UsageError("This workflow requires destructive scope.");
  }
  if (isMutationWorkflow(workflowId) && dryRun !== false) return previewMutation({ workflowId, input: args }, ctx);
  const normalizedUpload = await prepareUpload(workflowId, args);
  const resolvedArgs = isMutationWorkflow(workflowId)
    ? await resolveMutationInput(workflowId, args, ctx)
    : args;

  switch (workflowId) {
    case "workspace.map":
      return ctx.respond(await workspaceMap(ctx.client, { signal: ctx.signal }), { compactKind: "workspace" });
    case "items.search": {
      const limit = (args["limit"] as number | undefined) ?? 200;
      const progress = createProgressReporter(ctx.progress, limit, "items scanned");
      const result = await findItems(ctx, readRef(args, "space"), readRef(args, "board"),
        args["query"] as string, limit, args["cursor"] as { page: number; index: number } | undefined, progress);
      return ctx.respond(result, { compactKind: "item" });
    }
    case "boards.describe": {
      const { spaceId, boardId } = await resolveEntityPath(args, false, ctx) as { spaceId: string; boardId: string };
      const board = await ctx.client.boards.get({ spaceId, boardId }, { signal: ctx.signal });
      if (!describedBoard.safeParse(board).success) throw new PlakyResponseContractError("getBoard", "/");
      const groups = (board.groups ?? []).map(({ id, title }) => ({ id, title }));
      return ctx.respond({ id: board.id, title: board.title, groups, fields: describeFields(board) });
    }
    case "items.get":
      return ctx.respond(await ctx.client.items.get(
        { ...itemIds(await resolveEntityPath(args, true, ctx)), expand: ["fields", "group"] }, { signal: ctx.signal }));
    case "items.getSubscriptions":
      return ctx.respond(await readSubscriptions(await resolveEntityPath(args, true, ctx), ctx));
    case "items.moveToGroup": {
      const result = await ctx.attempt.mutate({
        operation: workflowId,
        targetIds: mutationTargetIds(resolvedArgs, "spaceId", "boardId", "itemId", "itemGroupId"),
        run: options => ctx.client.items.moveToGroup({
          ...itemIds(resolvedArgs),
          body: { itemGroupId: readRef(resolvedArgs, "itemGroup") },
        }, options),
      });
      return ctx.respond(mutationReceipt(workflowId, compactRecord(result, "item"), ctx));
    }
    case "items.overrideSubscriptions": {
      const body = { userIds: resolvedArgs["userIds"] as string[], teamIds: resolvedArgs["teamIds"] as string[] };
      await ctx.attempt.mutate({
        operation: workflowId,
        targetIds: mutationTargetIds(resolvedArgs, "spaceId", "boardId", "itemId"),
        run: options => ctx.client.items.overrideSubscriptions({ ...itemIds(resolvedArgs), body }, options),
      });
      return ctx.respond(mutationReceipt(workflowId, { ok: true, ...body }, ctx));
    }
    case "items.create": {
      const result = await ctx.attempt.mutate({
        operation: workflowId,
        targetIds: mutationTargetIds(resolvedArgs, "spaceId", "boardId"),
        createdIdKey: "itemId",
        run: options => ctx.client.items.create({
          spaceId: asSpaceId(readRef(resolvedArgs, "space")),
          boardId: asBoardId(readRef(resolvedArgs, "board")),
          body: resolvedArgs["body"] as ItemCreateBody,
        }, options),
      });
      return ctx.respond(mutationReceipt(workflowId, result, ctx));
    }
    case "items.bulkUpdate":
    case "items.updateFields": {
      const updates = resolvedArgs["updates"] as Array<{ itemId: string | number; body: Record<string, unknown> }>;
      const progress = createProgressReporter(ctx.progress, updates.length, "items updated");
      const targets = updates.map(update => ({
        ...mutationTargetIds(resolvedArgs, "spaceId", "boardId"), itemId: String(update.itemId),
      }));
      ctx.attempt.record(targets.map((targetIds, index) => ({
        operation: "items.updateFields", index, targetIds,
        status: "planned", phase: "preflight", attempted: false, mayHaveCommitted: false,
      })));
      for (const [index, update] of updates.entries()) {
        try {
          await ctx.attempt.mutate({
            operation: "items.updateFields", index, targetIds: targets[index]!,
            run: options => ctx.client.items.updateFields({
              spaceId: readRef(resolvedArgs, "space"), boardId: readRef(resolvedArgs, "board"), ...update,
            }, options),
          });
          await progress(index + 1);
        } catch (cause) {
          throw new PlakyPartialMutationError("Bulk item update did not complete.", ctx.attempt.snapshot().receipts, { cause, failedIndex: index });
        }
      }
      const receipts = ctx.attempt.snapshot().receipts;
      return ctx.respond({
        workflowId,
        status: "completed",
        targetIds: mutationTargetIds(resolvedArgs, "spaceId", "boardId"),
        receipts,
        result: receipts,
      });
    }
    case "comments.add": {
      const result = await ctx.attempt.mutate({
        operation: workflowId,
        targetIds: mutationTargetIds(resolvedArgs, "spaceId", "boardId", "itemId"),
        createdIdKey: "commentId",
        run: options => ctx.client.comments.create({
          spaceId: asSpaceId(readRef(resolvedArgs, "space")),
          boardId: asBoardId(readRef(resolvedArgs, "board")),
          itemId: asItemId(readRef(resolvedArgs, "item")),
          body: { text: resolvedArgs["text"] as string },
        }, options),
      });
      return ctx.respond(mutationReceipt(workflowId, result, ctx));
    }
    case "itemGroups.create": {
      const result = await ctx.attempt.mutate({
        operation: workflowId,
        targetIds: mutationTargetIds(resolvedArgs, "spaceId", "boardId"),
        createdIdKey: "itemGroupId",
        run: options => ctx.client.itemGroups.create({
          spaceId: asSpaceId(readRef(resolvedArgs, "space")), boardId: asBoardId(readRef(resolvedArgs, "board")),
          body: resolvedArgs["body"] as { title: string; color: string; ranking?: string },
        }, options),
      });
      return ctx.respond(mutationReceipt(workflowId, result, ctx));
    }
    case "itemGroups.update": {
      const result = await ctx.attempt.mutate({
        operation: workflowId,
        targetIds: mutationTargetIds(resolvedArgs, "spaceId", "boardId", "itemGroupId"),
        run: options => ctx.client.itemGroups.update({
          spaceId: asSpaceId(readRef(resolvedArgs, "space")), boardId: asBoardId(readRef(resolvedArgs, "board")),
          itemGroupId: readRef(resolvedArgs, "itemGroup"),
          body: resolvedArgs["body"] as { title: string; ranking: string; color: string },
        }, options),
      });
      return ctx.respond(mutationReceipt(workflowId, result, ctx));
    }
    case "itemFiles.upload": {
      if (normalizedUpload === undefined) throw new Error("upload normalization was not prepared");
      const form = buildFileUploadFormDataFromNormalized(normalizedUpload);
      const file = form.get("file");
      if (!(file instanceof Blob)) throw new Error("validated upload did not produce a file");
      const result = await ctx.attempt.mutate({
        operation: workflowId,
        targetIds: mutationTargetIds(resolvedArgs, "spaceId", "boardId", "itemId"),
        createdIdKey: "itemFileId",
        run: options => ctx.client.itemFiles.upload({
          spaceId: asSpaceId(readRef(resolvedArgs, "space")), boardId: asBoardId(readRef(resolvedArgs, "board")),
          itemId: asItemId(readRef(resolvedArgs, "item")), file, fileName: resolvedArgs["fileName"] as string,
        }, options),
      });
      return ctx.respond(mutationReceipt(workflowId, result, ctx));
    }
    case "itemFiles.update": {
      const result = await ctx.attempt.mutate({
        operation: workflowId,
        targetIds: mutationTargetIds(resolvedArgs, "spaceId", "boardId", "itemId", "itemFileId"),
        run: options => ctx.client.itemFiles.update({
          spaceId: asSpaceId(readRef(resolvedArgs, "space")), boardId: asBoardId(readRef(resolvedArgs, "board")),
          itemId: asItemId(readRef(resolvedArgs, "item")), itemFileId: readRef(resolvedArgs, "itemFile"),
          body: resolvedArgs["body"] as { name: string; description?: string },
        }, options),
      });
      return ctx.respond(mutationReceipt(workflowId, result, ctx));
    }
    case "comments.thread": {
      const resolved = await resolveEntityPath(args, true, ctx);
      const result = await ctx.client.comments.list({
        spaceId: asSpaceId(readRef(resolved, "space")),
        boardId: asBoardId(readRef(resolved, "board")),
        itemId: asItemId(readRef(resolved, "item")),
      }, { signal: ctx.signal });
      const data = result.data.slice(0, args["limit"] as number | undefined);
      const truncated = data.length < result.data.length;
      return ctx.respond({ data: data.map((comment) => compactRecord(comment, "comment")), hasMore: truncated, truncated });
    }
    case "export.items": {
      const format = (args["format"] as "jsonl" | "csv" | undefined) ?? "jsonl";
      const result = await readItemExportChunk(ctx.client, {
        space: readRef(args, "space") as EntityRef,
        board: readRef(args, "board") as EntityRef,
        format,
        csvSchema: args["csvSchema"] as ItemExportCsvSchema | undefined,
        signal: ctx.signal,
        maxItems: args["maxItems"] as number | undefined,
        maxBytes: Math.min((args["maxBytes"] as number | undefined) ?? EXPORT_CHUNK_BYTES, EXPORT_CHUNK_BYTES),
        cursor: args["cursor"] as { page: number; index: number } | undefined,
      });
      const continuation = result.nextCursor === undefined ? "complete" : `continue at page ${result.nextCursor.page}, index ${result.nextCursor.index}`;
      return ctx.respond(result, { summary: `Exported ${result.returned} ${format} item records (${result.bytes} UTF-8 bytes); ${continuation}.` });
    }
  }
}

async function resolveMutationInput(
  workflowId: MutationWorkflowId,
  args: Record<string, unknown>,
  ctx: McpToolContext,
  preview?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (workflowId === "items.updateFields" || workflowId === "items.bulkUpdate") {
    const resolved = await resolveEntityPath(args, false, ctx);
    const updates = args["updates"] as Array<{ itemId: EntityRef; body: Record<string, unknown> }>;
    const itemIds = updates.every((update) => entityId(update.itemId) !== undefined)
      ? updates.map((update) => entityId(update.itemId)!)
      : (await resolveItemsInBoard(ctx.client, {
        spaceId: readRef(resolved, "space"),
        boardId: readRef(resolved, "board"),
        items: updates.map((update) => update.itemId),
      }, { signal: ctx.signal })).map((item) => exactId(item, "item"));
    if (new Set(itemIds).size !== itemIds.length) throw new UsageError("Duplicate item IDs in updates.");
    const normalizedUpdates = updates.map((update, index) => {
      const itemId = itemIds[index]!;
      const normalized = normalizeItemUpdateFieldsPlan({
        spaceId: resolved["spaceId"] as string | number,
        boardId: resolved["boardId"] as string | number,
        itemId,
        body: update.body,
      });
      return { itemId, body: normalized.body };
    });
    return {
      ...resolved,
      updates: normalizedUpdates,
    };
  }
  if (workflowId === "itemGroups.update" || workflowId === "items.moveToGroup") {
    const resolved = await resolveEntityPath(args, workflowId === "items.moveToGroup", ctx);
    const itemGroupRef = readRef(args, "itemGroup");
    const directGroupId = entityId(itemGroupRef);
    const inspectDestination = workflowId === "items.moveToGroup" && preview !== undefined;
    const group = directGroupId === undefined || inspectDestination ? await resolveItemGroupInBoard(ctx.client, {
      spaceId: readRef(resolved, "space"), boardId: readRef(resolved, "board"), itemGroup: itemGroupRef,
    }, { signal: ctx.signal }) : { id: directGroupId };
    const itemGroupId = exactId(group, "item group");
    if (workflowId === "items.moveToGroup") {
      if (preview) preview["destination"] = { id: itemGroupId, ...(group.title === undefined ? {} : { title: group.title }) };
      return { ...resolved, itemGroupId };
    }
    const normalized = normalizeItemGroupUpdatePlan({
      spaceId: resolved["spaceId"] as string | number,
      boardId: resolved["boardId"] as string | number,
      itemGroupId,
      body: args["body"],
    });
    return { ...resolved, itemGroupId, body: normalized.body };
  }
  if (workflowId === "itemFiles.update") {
    const resolved = await resolveEntityPath(args, true, ctx);
    const itemFileRef = readRef(args, "itemFile");
    const itemFileId = entityId(itemFileRef) ?? exactId(await resolveItemFileOnItem(ctx.client, {
      spaceId: readRef(resolved, "space"), boardId: readRef(resolved, "board"), itemId: readRef(resolved, "item"),
      itemFile: itemFileRef,
    }, { signal: ctx.signal }), "item file");
    const normalized = normalizeItemFileUpdatePlan({
      spaceId: resolved["spaceId"] as string | number,
      boardId: resolved["boardId"] as string | number,
      itemId: resolved["itemId"] as string | number,
      itemFileId,
      body: args["body"],
    });
    return { ...resolved, itemFileId, body: normalized.body };
  }
  const resolved = await resolveEntityPath(args, workflowId === "comments.add" || workflowId === "items.overrideSubscriptions" || workflowId.startsWith("itemFiles."), ctx);
  if (workflowId === "items.overrideSubscriptions" && preview) {
    const { users, teams } = await readSubscriptions(resolved, ctx);
    const current = {
      ...(users && { userIds: users.map(user => user.id) }),
      ...(teams && { teamIds: teams.map(team => team.id) }),
    };
    const desired = { userIds: args["userIds"] as string[], teamIds: args["teamIds"] as string[] };
    Object.assign(preview, {
      current, desired,
      additions: subscriptionDifference(desired, current),
      removals: subscriptionDifference(current, desired),
      clearsAll: !desired.userIds.length && !desired.teamIds.length,
    });
  }
  if (workflowId === "items.create") {
    const sourceBody = args["body"] as Record<string, unknown>;
    let body: Record<string, unknown> = sourceBody;
    if (sourceBody["groupTitle"] !== undefined) {
      if (sourceBody["groupId"] !== undefined) throw new TypeError("body.groupId and body.groupTitle cannot both be provided");
      const group = await resolveItemGroupInBoard(ctx.client, {
        spaceId: resolved["spaceId"] as string | number,
        boardId: resolved["boardId"] as string | number,
        itemGroup: { title: sourceBody["groupTitle"] as string },
      }, { signal: ctx.signal });
      const itemGroupId = exactId(group, "item group");
      const { groupTitle: _groupTitle, ...withoutGroupTitle } = sourceBody;
      body = { ...withoutGroupTitle, groupId: itemGroupId };
    }
    const normalized = normalizeItemCreatePlan({
      spaceId: resolved["spaceId"] as string | number,
      boardId: resolved["boardId"] as string | number,
      body,
    });
    return { ...resolved, body: normalized.body };
  }
  if (workflowId === "comments.add") {
    const normalized = normalizeCommentPlan({
      spaceId: resolved["spaceId"] as string | number,
      boardId: resolved["boardId"] as string | number,
      itemId: resolved["itemId"] as string | number,
      body: { text: args["text"] },
    });
    return { ...resolved, text: normalized.body["text"] };
  }
  if (workflowId === "itemGroups.create") {
    const normalized = normalizeItemGroupCreatePlan({
      spaceId: resolved["spaceId"] as string | number,
      boardId: resolved["boardId"] as string | number,
      body: args["body"],
    });
    return { ...resolved, body: normalized.body };
  }
  return resolved;
}

type SubscriberIds = { userIds?: string[]; teamIds?: string[] };

function subscriptionDifference(left: SubscriberIds, right: SubscriberIds): SubscriberIds {
  const difference: SubscriberIds = {};
  for (const key of ["userIds", "teamIds"] as const) {
    if (left[key] && right[key]) {
      const existing = new Set(right[key]);
      difference[key] = left[key].filter(id => !existing.has(id));
    }
  }
  return difference;
}

const subscriptions = z.object({
  users: z.array(z.object({ id: int64Id, name: z.string().optional(), email: z.string().optional(), type: z.string().optional() })).optional(),
  teams: z.array(z.object({ id: int64Id, title: z.string().optional(), allUsersTeam: z.boolean().optional() })).optional(),
});

function itemIds(args: Record<string, unknown>) {
  return { spaceId: readRef(args, "space"), boardId: readRef(args, "board"), itemId: readRef(args, "item") };
}

async function readSubscriptions(args: Record<string, unknown>, ctx: McpToolContext) {
  return subscriptions.parse(await ctx.client.items.getSubscriptions(itemIds(args), { signal: ctx.signal }));
}

async function prepareUpload(workflowId: WorkflowId, args: Record<string, unknown>) {
  if (workflowId !== "itemFiles.upload") return undefined;
  const upload = await normalizeUpload({
    fileBase64: args["fileBase64"] as string,
    fileName: args["fileName"] as string,
    ...(args["contentType"] === undefined ? {} : { contentType: args["contentType"] as string }),
  }, resolveMaxUploadBytes());
  if (args["sha256"] !== undefined && args["sha256"] !== upload.sha256) {
    throw new UsageError("Upload content SHA-256 digest differs from the plan.");
  }
  return upload;
}

export async function previewMutation(input: WorkflowArguments<MutationWorkflowId>, ctx: McpToolContext) {
  const { workflowId } = input;
  const upload = await prepareUpload(workflowId, input.input);
  const preview: Record<string, unknown> = {};
  const resolved = await resolveMutationInput(workflowId, input.input, ctx, preview);
  if (upload) {
    delete resolved["fileBase64"];
    Object.assign(resolved, { fileName: upload.fileName, contentType: upload.mediaType, sha256: upload.sha256 });
    Object.assign(preview, { decodedBytes: upload.decodedBytes, mediaType: upload.mediaType });
  }
  const serializedInput = JSON.stringify(resolved);
  if (JSON.stringify(redactRecord(resolved)) !== serializedInput) throw new UsageError("Cannot return the exact plan input because it contains a credential.");
  const writeCount = Array.isArray(resolved["updates"]) ? resolved["updates"].length : 1;
  let note = "";
  if (workflowId === "items.moveToGroup") note = " The item is appended to the end of the destination group.";
  if (upload) note = " Reattach the original fileBase64 to the planned input to execute.";
  const definition = workflowDefinition(workflowId);
  return ctx.respond({
    workflowId,
    dryRun: true,
    input: resolved,
    ...(Object.keys(preview).length > 0 ? { preview } : {}),
    writeCount,
    destructive: definition.destructive,
    requiredScopes: definition.scopes,
    note: `Execution with dryRun=false performs ${writeCount} write${writeCount === 1 ? "" : "s"}.${note}`,
  });
}

async function resolveEntityPath(
  args: Record<string, unknown>,
  includeItem: boolean,
  ctx: McpToolContext,
): Promise<Record<string, unknown>> {
  const spaceRef = readRef(args, "space") as EntityRef;
  const boardRef = readRef(args, "board") as EntityRef;
  const directSpaceId = entityId(spaceRef);
  const directBoardId = entityId(boardRef);
  const resolvedScope = directSpaceId !== undefined && directBoardId !== undefined
    ? { space: { id: directSpaceId }, board: { id: directBoardId } }
    : await resolveSpaceAndBoard(ctx.client, { space: spaceRef, board: boardRef }, { signal: ctx.signal });
  const resolved: Record<string, unknown> = {
    ...withoutAliases(args),
    spaceId: exactId(resolvedScope.space, "space"),
    boardId: exactId(resolvedScope.board, "board"),
  };
  if (includeItem) {
    const itemRef = readRef(args, "item") as EntityRef;
    const directItemId = entityId(itemRef);
    if (directItemId !== undefined) resolved["itemId"] = directItemId;
    else {
      const [item] = await resolveItemsInBoard(ctx.client, {
        spaceId: resolved["spaceId"] as string,
        boardId: resolved["boardId"] as string,
        items: [itemRef],
      }, { signal: ctx.signal });
      resolved["itemId"] = exactId(item, "item");
    }
  }
  return resolved;
}

function withoutAliases(args: Record<string, unknown>): Record<string, unknown> {
  const {
    space: _space, board: _board, item: _item, itemGroup: _itemGroup, itemFile: _itemFile,
    spaceId: _spaceId, boardId: _boardId, itemId: _itemId, itemGroupId: _itemGroupId, itemFileId: _itemFileId,
    ...rest
  } = args;
  return rest;
}

function exactId(value: { id?: string | number | undefined } | undefined, label: string): string {
  if (value?.id === undefined) throw new Error(`${label} resolver returned no ID`);
  return int64Id.parse(value.id);
}

function entityId(value: EntityRef): string | undefined {
  const candidate = typeof value === "object" && value !== null ? (value as { id?: unknown }).id : value;
  if (typeof candidate === "number" || (typeof candidate === "string" && /^\d+$/.test(candidate))) {
    return int64Id.parse(candidate);
  }
  return undefined;
}

function mutationReceipt(
  workflowId: MutationWorkflowId,
  result: unknown,
  ctx: McpToolContext,
): Record<string, unknown> {
  const receipts = ctx.attempt.snapshot().receipts;
  const receipt = receipts[0];
  if (!receipt) throw new Error("Mutation completed without a receipt.");
  return {
    workflowId,
    status: receipt.status,
    targetIds: receipt.targetIds,
    receipts,
    result,
  };
}

function mutationTargetIds(resolved: Record<string, unknown>, ...keys: string[]): Record<string, string> {
  return Object.fromEntries(
    keys
      .filter((key) => resolved[key] !== undefined)
      .map((key) => [key, String(resolved[key])]),
  );
}

function readRef(args: Record<string, unknown>, name: EntityName): string | number {
  return (args[name] ?? args[`${name}Id`]) as string | number;
}

function isMutationWorkflow(workflowId: WorkflowId): workflowId is MutationWorkflowId {
  return (MUTATION_WORKFLOW_IDS as readonly string[]).includes(workflowId);
}
