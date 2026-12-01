#!/usr/bin/env node

import { execFile, spawnSync } from "node:child_process";
import { connectMcpServer } from "./lib/mcp-protocol.mjs";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  attemptMutationOnce, createArtifactLedger, createMutationAttemptLedger, createRunMarker, trackArtifact,
} from "./live/mutation-budget.mjs";
import {
  cleanupOwnedArtifacts, collectPages, createCleanupCoordinator, createShutdownCoordinator,
  executeWithCleanup, isOwnedArtifact, verifyDeleteOutcome, waitForAbsent,
} from "./live/cleanup.mjs";
import {
  redact, serializeLiveFailure, serializeLiveSummary, SKIP_PREREQUISITE, SKIP_UNSUPPORTED,
} from "./live/safe-output.mjs";
import {
  assertBareFileList, assertVoidResult, createFixtureFormData, createTextFixture,
  normalizePlakyBaseURL, preflightLiveSweep, summarizeDownloadLink,
} from "./live/contracts.mjs";
import { parseLiveJSON, readBoundedLiveText } from "./live/http.mjs";

export {
  attemptMutationOnce, cleanupOwnedArtifacts, collectPages, createArtifactLedger, createCleanupCoordinator,
  createMutationAttemptLedger, createRunMarker, createShutdownCoordinator, executeWithCleanup,
  isOwnedArtifact, serializeLiveFailure, serializeLiveSummary, trackArtifact, verifyDeleteOutcome, waitForAbsent,
  assertBareFileList, assertVoidResult, createFixtureFormData, createTextFixture,
  normalizePlakyBaseURL, preflightLiveSweep, summarizeDownloadLink,
};

const root = fileURLToPath(new URL("..", import.meta.url));
const apiKey = process.env["PLAKY115_API_KEY"] ?? process.env["PLAKY115_API_KEY_AUTH"];
const baseURL = normalizePlakyBaseURL(process.env["PLAKY115_BASE_URL"] ?? "https://api.plaky.com");
const spaceId = String(process.env["PLAKY115_SMOKE_SPACE_ID"] ?? "");
const boardId = String(process.env["PLAKY115_SMOKE_BOARD_ID"] ?? "");
const wantSDK = process.env["PLAKY115_LIVE_SDK"] !== "0";
const wantCLI = process.env["PLAKY115_LIVE_CLI"] !== "0";
const wantMCP = process.env["PLAKY115_LIVE_MCP"] !== "0";
const allowArchive = process.env["PLAKY115_SMOKE_ALLOW_ARCHIVE"] === "1";

const runMarker = createRunMarker(randomUUID());
const ledger = createArtifactLedger(runMarker);
const attemptedMutations = {
  ...createMutationAttemptLedger(),
  ...Object.fromEntries([
    "moveItemToGroup", "overrideSubscriptions", "updateItemField", "updateItemFields", "updateItemFieldsRejected",
    "updateItemFieldsCurated", "updateItemComment", "replaceCommentReactionsSet", "replaceCommentReactionsClear",
  ].map((family) => [family, new Set()])),
};
const summary = [];
const probeField = { selected: false, key: undefined };
let liveBuilds = {};
let activeSweep;
let stopping = false;
function assertDispatchAllowed() {
  if (stopping) throw new Error("live sweep interrupted");
}
const transportFetch = globalThis.fetch;
const pendingFetches = new Set();
let writeDispatches = 0;
function probeFetch(...args) {
  assertDispatchAllowed();
  const [input, init] = args;
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (String(method).toUpperCase() !== "GET") writeDispatches++;
  const request = transportFetch(...args);
  pendingFetches.add(request);
  return request.finally(() => pendingFetches.delete(request));
}
const cleanupOnce = createCleanupCoordinator(async () => {
  await Promise.allSettled(pendingFetches);
  await cleanup();
});
const shutdownOnce = createShutdownCoordinator({
  cleanup: cleanupOnce,
  async stopAndDrain() {
    stopping = true;
    await activeSweep?.catch(() => {});
  },
  exit: (code) => process.exit(code),
  onError: (error) => console.error(serializeLiveFailure(error)),
});

async function main() {
  try {
    liveBuilds = await preflightLiveSweep({
      apiKey,
      spaceId,
      boardId,
      allowArchive,
      wantSDK,
      wantCLI,
      wantMCP,
      checks: {
        sdk: ensureSDKBuilt,
        cli: ensureCLIBuilt,
        mcp: ensureMCPBuilt,
      },
    });
  } catch (error) {
    console.error(serializeLiveFailure(error));
    process.exitCode = 2;
    return;
  }
  process.on("SIGINT", () => {
    void shutdownOnce(130);
  });
  process.on("SIGTERM", () => {
    void shutdownOnce(143);
  });

  try {
    activeSweep = (async () => {
      await directAPISweep();
      if (wantSDK) await sdkSweep();
      if (wantCLI) await cliSweep();
      if (wantMCP) await mcpSweep();
    })();
    await executeWithCleanup(() => activeSweep, cleanupOnce);
    printSummary();
  } catch (err) {
    console.error(serializeLiveFailure(err));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

function smokeTitle(prefix) {
  return `${runMarker}${prefix}:${new Date().toISOString().replace(/[:.]/g, "-")}`;
}

function smokeText(prefix) {
  return `${runMarker}${prefix}`;
}

function record(area, name, detail = {}, status) {
  summary.push({ area, name, detail, status });
}

async function countWrites(run) {
  const before = writeDispatches;
  const result = await run();
  return { result, writes: writeDispatches - before };
}

function trackCreatedComment(itemId, commentId, surface, operation, content) {
  if (itemId !== undefined && commentId !== undefined) {
    trackArtifact(ledger, "comments", { itemId: String(itemId), id: String(commentId), surface, operation, content });
  }
}

function forgetCreatedCommentsForItem(itemId) {
  for (let i = ledger.comments.length - 1; i >= 0; i--) {
    if (String(ledger.comments[i].itemId) === String(itemId)) ledger.comments.splice(i, 1);
  }
}

function forgetArtifact(family, id) {
  const index = ledger[family].findIndex((artifact) => String(artifact.id) === String(id));
  if (index >= 0) ledger[family].splice(index, 1);
}

function api(...args) {
  assertDispatchAllowed();
  return directRequest(...args);
}

async function directRequest(method, path, body, options = {}) {
  const url = `${baseURL.replace(/\/$/, "")}${path}`;
  const headers = { "X-API-Key": apiKey, Accept: "application/json" };
  const multipart = body instanceof FormData;
  if (body !== undefined && !multipart) headers["Content-Type"] = "application/json";
  const init = { method, headers, redirect: "error" };
  if (body !== undefined) init.body = multipart ? body : JSON.stringify(body);
  const resp = await fetch(url, init);
  const text = await readBoundedLiveText(resp);
  let parsed;
  try { parsed = text ? parseLiveJSON(text) : undefined; } catch { parsed = text; }
  if (!resp.ok) {
    const error = new Error(`${method} ${path} failed with HTTP ${resp.status}`);
    error.status = resp.status;
    throw error;
  }
  if (options.responseType === "void") {
    if (text.trim() !== "") throw new Error(`${method} ${path} returned a body for a void operation`);
    return undefined;
  }
  return parsed;
}

function attemptProbeMutation(family, id, mutate) {
  assertDispatchAllowed();
  return attemptMutationOnce(attemptedMutations, family, id, mutate);
}

async function probeItemWorkflows(surface, itemId, groupId, { move, clear, read, remove }) {
  assertRunOwned(surface, "items", itemId);
  assertRunOwned(surface, "groups", groupId);
  const moved = await attemptProbeMutation("moveItemToGroup", itemId, move);
  if (String(moved?.id) !== String(itemId) || String(moved.group?.id ?? moved.group) !== String(groupId)) {
    throw new Error(`${surface} move returned an unexpected item or group`);
  }
  record(surface, "moveItemToGroup");
  await attemptProbeMutation("overrideSubscriptions", itemId, clear);
  record(surface, "overrideSubscriptions");
  const subscriptions = await read();
  if (![subscriptions?.users, subscriptions?.teams].every(ids => Array.isArray(ids) && ids.length === 0)) {
    throw new Error(`${surface} subscriber replacement was not reflected by getSubscriptions`);
  }
  record(surface, "getSubscriptions");
  await attemptProbeMutation("items", itemId, remove);
  forgetArtifact("items", itemId);
  forgetCreatedCommentsForItem(itemId);
  record(surface, "deleteItem", { itemId });
}

function assertRunOwned(surface, family, id) {
  if (!ledger[family].some(entry => entry.id === String(id) && entry.surface === surface && isOwnedArtifact(entry, runMarker))) {
    throw new Error(`Missing run-owned ${family} target for ${surface}`);
  }
}

function selectProbeField(fields) {
  if (fields !== undefined && !Array.isArray(fields)) throw new Error("board fields must be an array");
  for (const type of ["NUMBER", "STRING", "RICH_TEXT"]) {
    const field = (fields ?? []).find(entry => entry?.type === type && typeof entry.key === "string" && entry.key !== "");
    if (field) return { key: field.key, type };
  }
  return undefined;
}

async function expectRejection(run, isExpected) {
  try {
    await run();
  } catch (error) {
    if (isExpected(error)) return;
    throw error;
  }
  throw new Error("an update with an unknown field key was accepted");
}

async function probeItemWrites(surface, itemId, commentId, adapter) {
  for (const hook of [
    "readBoardFields", "readItem", "updateField", "updateFields", "rejectFields",
    "updateComment", "readComments", "replaceReactions", "deleteComment",
  ]) {
    if (typeof adapter[hook] !== "function") throw new Error(`${surface} item write probe is missing ${hook}`);
  }
  if (typeof adapter.observesEmptyDeleteBody !== "boolean" || (surface !== "api" && !adapter.curated)) {
    throw new Error(`${surface} item write probe is incomplete`);
  }
  assertRunOwned(surface, "items", itemId);
  assertRunOwned(surface, "comments", commentId);

  const curated = adapter.curated;
  const field = selectProbeField(await adapter.readBoardFields());
  if (!probeField.selected) Object.assign(probeField, { selected: true, key: field?.key });
  else if (probeField.key !== field?.key) throw new Error(`${surface} board read selected a different probe field than the first section`);
  if (!field) {
    const skipped = ["updateItemField", "updateItemFields", "updateItemFields.rejected"];
    if (curated) skipped.push(curated.dryRunName, curated.executeName);
    for (const operation of skipped) record(surface, operation, {}, SKIP_PREREQUISITE);
  } else {
    const [first, second, rejected, bulk] = field.type === "NUMBER"
      ? [7, 11, 13, 17]
      : ["field", "fields", "rejected", "curated"].map(step => smokeText(`${surface}-${step}`));
    const expectFieldValue = async (expected, step) => {
      const fields = (await adapter.readItem())?.fields;
      if (!Array.isArray(fields)) throw new Error(`${surface} item read-back is missing its fields`);
      if (!Object.is(fields.find(entry => entry?.key === field.key)?.value, expected)) {
        throw new Error(`${surface} item read-back after ${step} does not hold the expected field value`);
      }
    };
    await attemptProbeMutation("updateItemField", itemId, () => adapter.updateField(field.key, { value: first }));
    await expectFieldValue(first, "updateItemField");
    record(surface, "updateItemField", { itemId });
    await attemptProbeMutation("updateItemFields", itemId, () => adapter.updateFields({ [field.key]: second }));
    await expectFieldValue(second, "updateItemFields");
    record(surface, "updateItemFields", { itemId });
    await attemptProbeMutation("updateItemFieldsRejected", itemId, () => adapter.rejectFields({
      [field.key]: rejected,
      [smokeText("unknown-field")]: rejected,
    }));
    await expectFieldValue(second, "the rejected updateItemFields");
    record(surface, "updateItemFields.rejected", { itemId, httpStatus: 400, applied: false });
    if (curated) {
      const body = { [field.key]: bulk };
      const preview = await curated.preview(body);
      await expectFieldValue(second, "the curated dry run");
      record(surface, curated.dryRunName, { itemId, ...preview });
      const executed = await attemptProbeMutation("updateItemFieldsCurated", itemId, () => curated.execute(body));
      await expectFieldValue(bulk, "the curated execution");
      record(surface, curated.executeName, { itemId, ...executed });
    }
  }

  const findComment = async () => {
    const comments = await adapter.readComments();
    if (!Array.isArray(comments)) throw new Error(`${surface} comment thread must be an array`);
    return comments.find(entry => String(entry?.id) === String(commentId));
  };
  const text = smokeText(`${surface}-comment-updated`);
  await attemptProbeMutation("updateItemComment", commentId, () => adapter.updateComment(text));
  const updated = await findComment();
  if (updated?.content !== text) throw new Error(`${surface} updateItemComment was not reflected by the thread`);
  if (typeof updated.updatedAt !== "string" || updated.updatedAt === "") {
    throw new Error(`${surface} updateItemComment did not set updatedAt`);
  }
  record(surface, "updateItemComment", { commentId });
  record(surface, "updateItemComment.updatedAt", { commentId });

  const reactionMap = (response) => {
    const reactions = response?.reactions;
    if (!reactions || typeof reactions !== "object" || Array.isArray(reactions)) {
      throw new Error(`${surface} replaceCommentReactions must return a reactions map`);
    }
    return reactions;
  };
  const added = reactionMap(await attemptProbeMutation(
    "replaceCommentReactionsSet", commentId, () => adapter.replaceReactions([{ value: "1f44d" }]),
  ));
  if (Object.keys(added).join() !== "1f44d" || !Array.isArray(added["1f44d"]) || added["1f44d"].length !== 1) {
    throw new Error(`${surface} replaceCommentReactions did not return exactly one reaction`);
  }
  const cleared = reactionMap(await attemptProbeMutation(
    "replaceCommentReactionsClear", commentId, () => adapter.replaceReactions([]),
  ));
  if (Object.keys(cleared).length !== 0) throw new Error(`${surface} replaceCommentReactions did not clear the reactions`);
  record(surface, "replaceCommentReactions", { commentId, reactions: 1, cleared: true });

  await attemptProbeMutation("comments", commentId, () => adapter.deleteComment());
  if (await findComment()) throw new Error(`${surface} deleted comment is still in the thread`);
  forgetArtifact("comments", commentId);
  record(surface, "deleteItemComment", { commentId });
  if (!adapter.observesEmptyDeleteBody) {
    record(surface, "deleteItemComment.emptyBody", { commentId, surfaceDiscardsVoidBody: true }, SKIP_UNSUPPORTED);
  }
}

async function deleteItemGroupWithVerification(itemGroupId, remove) {
  return verifyDeleteOutcome(remove, () => waitForAbsent(() => itemGroupIsAbsent(itemGroupId)));
}

async function deleteTrackedItemGroupWithVerification(itemGroupId, remove) {
  return attemptProbeMutation(
    "groups",
    itemGroupId,
    () => deleteItemGroupWithVerification(itemGroupId, remove),
  );
}

async function itemGroupIsAbsent(itemGroupId) {
  const path = `/v1/public/spaces/${spaceId}/boards/${boardId}/item-groups/${itemGroupId}`;
  const response = await fetch(`${baseURL.replace(/\/$/, "")}${path}`, {
    headers: { "X-API-Key": apiKey, Accept: "application/json" },
    redirect: "error",
  });
  await readBoundedLiveText(response);
  if (response.status === 404) return true;
  if (!response.ok) {
    const error = new Error(`GET item group state failed with HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return false;
}

async function directAPISweep() {
  record("api", "listSpaces", { count: (await api("GET", "/v1/public/spaces?page=1&pageSize=20"))?.data?.length ?? 0 });
  record("api", "getSpace");
  await api("GET", `/v1/public/spaces/${spaceId}?expand=board`);
  record("api", "listBoards");
  await api("GET", `/v1/public/spaces/${spaceId}/boards?page=1&pageSize=20`);
  record("api", "getBoard");
  await api("GET", `/v1/public/spaces/${spaceId}/boards/${boardId}`);
  const items = await api("GET", `/v1/public/spaces/${spaceId}/boards/${boardId}/items?page=1&pageSize=10`);
  record("api", "listItems", { count: items?.data?.length ?? 0, hasMore: items?.hasMore === true });

  const tag = smokeTitle("api");
  const created = await api("POST", `/v1/public/spaces/${spaceId}/boards/${boardId}/items`, { title: tag });
  const newId = idOf(created);
  if (newId === undefined) throw new Error("api item create response is missing an ID");
  trackArtifact(ledger, "items", { id: String(newId), title: tag, surface: "api", operation: "createItem" });
  record("api", "createItem", { itemId: newId });

  await api("GET", `/v1/public/spaces/${spaceId}/boards/${boardId}/items/${newId}`);
  record("api", "getItem");
  const content = smokeText("api-comment");
  const comment = await api("POST", `/v1/public/spaces/${spaceId}/boards/${boardId}/items/${newId}/comments`, { text: content });
  const cId = idOf(comment);
  trackCreatedComment(newId, cId, "api", "createItemComment", content);
  record("api", "createItemComment", { commentId: cId });
  await directAPIItemFileSweep(newId);
  await directAPIItemWriteSweep(newId, cId);

  await directAPIItemGroupSweep(newId);

  record("api", "listTeams", { count: (await api("GET", "/v1/public/teams?page=1&pageSize=5"))?.data?.length ?? 0 });
  record("api", "listUsers", { count: (await api("GET", "/v1/public/users?page=1&pageSize=5"))?.data?.length ?? 0 });
  record("api", "getCurrentUser", { email: maskedEmail((await api("GET", "/v1/public/users/me")).email) });
}

async function directAPIItemGroupSweep(itemId) {
  const path = `/v1/public/spaces/${spaceId}/boards/${boardId}/item-groups`;
  const listed = await api("GET", `${path}?page=1&pageSize=200`);
  record("api", "itemGroups.list", { count: listed?.data?.length ?? 0 });

  const title = smokeTitle("api-group");
  const created = await api("POST", path, { title, color: "#3366FF", ranking: "0|hzzzzz:" });
  const groupId = idOf(created);
  if (groupId === undefined) throw new Error("api item group create response is missing an ID");
  trackArtifact(ledger, "groups", { id: String(groupId), title, surface: "api", operation: "itemGroups.create" });
  record("api", "itemGroups.create", { itemGroupId: groupId });

  const current = await api("GET", `${path}/${groupId}`);
  record("api", "itemGroups.get", { itemGroupId: groupId });
  await api("PUT", `${path}/${groupId}`, {
    title: smokeTitle("api-group-updated"),
    color: current?.color ?? "#3366FF",
    ranking: current?.ranking ?? "0|hzzzzz:",
  });
  record("api", "itemGroups.update", { itemGroupId: groupId });
  const itemPath = `/v1/public/spaces/${spaceId}/boards/${boardId}/items/${itemId}`;
  await probeItemWorkflows("api", itemId, groupId, {
    move: () => api("PATCH", `${itemPath}/group`, { itemGroupId: JSON.rawJSON(String(groupId)) }),
    clear: () => api("PUT", `${itemPath}/subscriptions`, { userIds: [], teamIds: [] }, { responseType: "void" }),
    read: () => api("GET", `${itemPath}/subscriptions`),
    remove: () => api("DELETE", itemPath, undefined, { responseType: "void" }),
  });
  await deleteTrackedItemGroupWithVerification(groupId, async () => {
    assertVoidResult(await api("DELETE", `${path}/${groupId}`, undefined, { responseType: "void" }), "api item group delete");
  });
  forgetArtifact("groups", groupId);
  record("api", "itemGroups.delete", { itemGroupId: groupId });

  const archiveTitle = smokeTitle("api-group-archive");
  const archiveGroup = await api("POST", path, { title: archiveTitle, color: "#3366FF", ranking: "0|hzzzzz:" });
  const archiveId = idOf(archiveGroup);
  if (archiveId === undefined) throw new Error("api archive-group create response is missing an ID");
  trackArtifact(ledger, "groups", { id: String(archiveId), title: archiveTitle, surface: "api", operation: "itemGroups.archive" });
  assertVoidResult(await api("PUT", `${path}/${archiveId}/archive`, undefined, { responseType: "void" }), "api item group archive");
  record("api", "itemGroups.archive", { itemGroupId: archiveId });
  try {
    await deleteTrackedItemGroupWithVerification(archiveId, async () => {
      assertVoidResult(await api("DELETE", `${path}/${archiveId}`, undefined, { responseType: "void" }), "api archived item group delete");
    });
    forgetArtifact("groups", archiveId);
  } catch (error) {
    throw archivedGroupDeletionError(archiveId, error);
  }
}

async function directAPIItemWriteSweep(itemId, commentId) {
  const boardPath = `/v1/public/spaces/${spaceId}/boards/${boardId}`;
  const itemPath = `${boardPath}/items/${itemId}`;
  const commentPath = `${itemPath}/comments/${commentId}`;
  await probeItemWrites("api", itemId, commentId, {
    observesEmptyDeleteBody: true,
    readBoardFields: async () => (await api("GET", boardPath))?.fields,
    readItem: () => api("GET", itemPath),
    updateField: (key, body) => api("PATCH", `${itemPath}/fields/${encodeURIComponent(key)}`, body),
    updateFields: (body) => api("PATCH", `${itemPath}/fields`, body),
    rejectFields: (body) => expectRejection(() => api("PATCH", `${itemPath}/fields`, body), error => error?.status === 400),
    updateComment: (text) => api("PUT", commentPath, { text }),
    readComments: () => api("GET", `${itemPath}/comments`),
    replaceReactions: (reactions) => api("PUT", `${commentPath}/reactions`, { reactions }),
    deleteComment: async () => {
      assertVoidResult(await api("DELETE", commentPath, undefined, { responseType: "void" }), "api comment delete");
    },
  });
}

async function directAPIItemFileSweep(itemId) {
  const path = `/v1/public/spaces/${spaceId}/boards/${boardId}/items/${itemId}/files`;
  const fixture = createTextFixture(runMarker, "api");
  const uploaded = await api("POST", path, createFixtureFormData(fixture));
  const itemFileId = idOf(uploaded);
  if (itemFileId === undefined) throw new Error("api item file upload response is missing an ID");
  trackArtifact(ledger, "files", { itemId: String(itemId), id: String(itemFileId), name: fixture.fileName, surface: "api", operation: "itemFiles.upload" });
  record("api", "itemFiles.upload", { itemFileId });

  const files = assertBareFileList(await api("GET", path), "api itemFiles.list");
  record("api", "itemFiles.list", { count: files.length });
  await api("GET", `${path}/${itemFileId}`);
  record("api", "itemFiles.get", { itemFileId });
  const download = await api("GET", `${path}/${itemFileId}/download`);
  record("api", "itemFiles.download", summarizeDownloadLink(download));
  await api("PUT", `${path}/${itemFileId}`, {
    name: `${runMarker}updated-api.txt`,
    description: smokeText("api-file-description"),
  });
  record("api", "itemFiles.update", { itemFileId });
  await attemptProbeMutation("files", itemFileId, async () => {
    assertVoidResult(await api("DELETE", `${path}/${itemFileId}`, undefined, { responseType: "void" }), "api item file delete");
  });
  forgetArtifact("files", itemFileId);
  record("api", "itemFiles.delete", { itemFileId });
}

async function sdkSweep() {
  const built = liveBuilds.sdkBuilt;
  if (!built) {
    throw new Error("SDK build missing. Run `npm --prefix sdk run build` before live sweep.");
  }
  const { PlakyClient, PlakyApiError, SpaceId, BoardId, ItemId, bulkUpdateItems } = await import(`${root}sdk/esm/index.js`);
  const client = new PlakyClient({ apiKey, serverURL: baseURL, fetch: probeFetch });

  const spaces = await client.spaces.list({ page: 1, pageSize: 10 });
  record("sdk", "client.spaces.list", { count: spaces?.data?.length ?? 0 });

  await client.spaces.get(SpaceId(spaceId));
  record("sdk", "client.spaces.get");

  const boards = await client.boards.listAll({ spaceId: SpaceId(spaceId) });
  record("sdk", "client.boards.listAll", { count: boards.length });

  let iterCount = 0;
  for await (const _it of client.items.iterate({ spaceId: SpaceId(spaceId), boardId: BoardId(boardId), pageSize: 5, limit: 5 })) {
    iterCount++;
  }
  record("sdk", "client.items.iterate(limit=5)", { yielded: iterCount });

  const tag = smokeTitle("sdk");
  const created = await client.items.create({ spaceId: SpaceId(spaceId), boardId: BoardId(boardId), body: { title: tag } });
  const newId = idOf(created);
  if (newId === undefined) throw new Error("sdk item create response is missing an ID");
  trackArtifact(ledger, "items", { id: String(newId), title: tag, surface: "sdk", operation: "items.create" });
  record("sdk", "client.items.create", { itemId: newId });

  const content = smokeText("sdk-comment");
  const comment = await client.comments.create({
    spaceId: SpaceId(spaceId),
    boardId: BoardId(boardId),
    itemId: ItemId(newId),
    body: { text: content },
  });
  const cId = idOf(comment);
  trackCreatedComment(newId, cId, "sdk", "comments.create", content);
  record("sdk", "client.comments.create", { commentId: cId });
  await sdkItemFileSweep(client, { SpaceId, BoardId, ItemId }, newId);
  await sdkItemWriteSweep(client, { SpaceId, BoardId, ItemId, PlakyApiError, bulkUpdateItems }, newId, cId);

  await sdkItemGroupSweep(client, { SpaceId, BoardId }, newId);

  record("sdk", "rateLimit.last", client.rateLimit.last);
}

async function sdkItemGroupSweep(client, ids, itemId) {
  const scope = { spaceId: ids.SpaceId(spaceId), boardId: ids.BoardId(boardId) };
  const listed = await client.itemGroups.list({ ...scope, page: 1, pageSize: 200 });
  record("sdk", "itemGroups.list", { count: listed?.data?.length ?? 0 });

  const title = smokeTitle("sdk-group");
  const created = await client.itemGroups.create({ ...scope, body: { title, color: "#3366FF", ranking: "0|hzzzzz:" } });
  const groupId = idOf(created);
  if (groupId === undefined) throw new Error("sdk item group create response is missing an ID");
  trackArtifact(ledger, "groups", { id: String(groupId), title, surface: "sdk", operation: "itemGroups.create" });
  record("sdk", "itemGroups.create", { itemGroupId: groupId });
  const current = await client.itemGroups.get({ ...scope, itemGroupId: groupId });
  record("sdk", "itemGroups.get", { itemGroupId: groupId });
  await client.itemGroups.update({
    ...scope,
    itemGroupId: groupId,
    body: {
      title: smokeTitle("sdk-group-updated"),
      color: current.color ?? "#3366FF",
      ranking: current.ranking ?? "0|hzzzzz:",
    },
  });
  record("sdk", "itemGroups.update", { itemGroupId: groupId });
  const item = { ...scope, itemId };
  await probeItemWorkflows("sdk", itemId, groupId, {
    move: () => client.items.moveToGroup({ ...item, body: { itemGroupId: groupId } }),
    clear: () => client.items.overrideSubscriptions({ ...item, body: { userIds: [], teamIds: [] } }),
    read: () => client.items.getSubscriptions(item),
    remove: () => client.items.delete(item),
  });
  await deleteTrackedItemGroupWithVerification(groupId, async () => {
    assertVoidResult(await client.itemGroups.delete({ ...scope, itemGroupId: groupId }), "sdk item group delete");
  });
  forgetArtifact("groups", groupId);
  record("sdk", "itemGroups.delete", { itemGroupId: groupId });

  const archiveTitle = smokeTitle("sdk-group-archive");
  const archiveGroup = await client.itemGroups.create({ ...scope, body: { title: archiveTitle, color: "#3366FF", ranking: "0|hzzzzz:" } });
  const archiveId = idOf(archiveGroup);
  if (archiveId === undefined) throw new Error("sdk archive-group create response is missing an ID");
  trackArtifact(ledger, "groups", { id: String(archiveId), title: archiveTitle, surface: "sdk", operation: "itemGroups.archive" });
  assertVoidResult(await client.itemGroups.archive({ ...scope, itemGroupId: archiveId }), "sdk item group archive");
  record("sdk", "itemGroups.archive", { itemGroupId: archiveId });
  try {
    await deleteTrackedItemGroupWithVerification(archiveId, async () => {
      assertVoidResult(await client.itemGroups.delete({ ...scope, itemGroupId: archiveId }), "sdk archived item group delete");
    });
    forgetArtifact("groups", archiveId);
  } catch (error) {
    throw archivedGroupDeletionError(archiveId, error);
  }
}

async function sdkItemWriteSweep(client, sdk, itemId, commentId) {
  const scope = { spaceId: sdk.SpaceId(spaceId), boardId: sdk.BoardId(boardId) };
  const item = { ...scope, itemId: sdk.ItemId(itemId) };
  const comment = { ...item, itemCommentId: commentId };
  const bulkUpdate = async (body, dryRun, status, expectedWrites) => {
    const { result: receipts, writes } = await countWrites(() => sdk.bulkUpdateItems(client, {
      space: spaceId, board: boardId, updates: [{ itemId, body }], dryRun,
    }));
    const [receipt] = receipts;
    if (receipts.length !== 1 || receipt.status !== status || receipt.attempted !== !dryRun || receipt.mayHaveCommitted
      || receipt.targetIds?.itemId !== String(itemId) || writes !== expectedWrites) {
      throw new Error(`sdk bulkUpdateItems did not return one ${status} receipt with ${expectedWrites} writes`);
    }
    return { receipts: receipts.length, writes };
  };
  await probeItemWrites("sdk", itemId, commentId, {
    observesEmptyDeleteBody: false,
    readBoardFields: async () => (await client.boards.get(scope)).fields,
    readItem: () => client.items.get(item),
    updateField: (key, body) => client.items.updateField({ ...item, itemFieldKey: key, body }),
    updateFields: (body) => client.items.updateFields({ ...item, body }),
    rejectFields: (body) => expectRejection(
      () => client.items.updateFields({ ...item, body }),
      error => error instanceof sdk.PlakyApiError && error.status === 400,
    ),
    updateComment: (text) => client.comments.update({ ...comment, body: { text } }),
    readComments: async () => (await client.comments.list(item)).data,
    replaceReactions: (reactions) => client.reactions.replace({ ...comment, body: { reactions } }),
    deleteComment: async () => {
      assertVoidResult(await client.comments.delete(comment), "sdk comment delete");
    },
    curated: {
      dryRunName: "bulkUpdateItems dryRun",
      executeName: "bulkUpdateItems",
      preview: (body) => bulkUpdate(body, true, "planned", 0),
      execute: (body) => bulkUpdate(body, false, "completed", 1),
    },
  });
}

async function sdkItemFileSweep(client, ids, itemId) {
  const scope = { spaceId: ids.SpaceId(spaceId), boardId: ids.BoardId(boardId), itemId: ids.ItemId(itemId) };
  const fixture = createTextFixture(runMarker, "sdk");
  const uploaded = await client.itemFiles.upload({
    ...scope,
    file: new Blob([fixture.bytes], { type: fixture.contentType }),
    fileName: fixture.fileName,
  });
  const itemFileId = idOf(uploaded);
  if (itemFileId === undefined) throw new Error("sdk item file upload response is missing an ID");
  trackArtifact(ledger, "files", { itemId: String(itemId), id: String(itemFileId), name: fixture.fileName, surface: "sdk", operation: "itemFiles.upload" });
  record("sdk", "itemFiles.upload", { itemFileId });
  const files = assertBareFileList(await client.itemFiles.list(scope), "sdk itemFiles.list");
  record("sdk", "itemFiles.list", { count: files.length });
  await client.itemFiles.get({ ...scope, itemFileId });
  record("sdk", "itemFiles.get", { itemFileId });
  const download = await client.itemFiles.getDownload({ ...scope, itemFileId });
  record("sdk", "itemFiles.download", summarizeDownloadLink(download));
  await client.itemFiles.update({
    ...scope,
    itemFileId,
    body: { name: `${runMarker}updated-sdk.txt`, description: smokeText("sdk-file-description") },
  });
  record("sdk", "itemFiles.update", { itemFileId });
  await attemptProbeMutation("files", itemFileId, async () => {
    assertVoidResult(await client.itemFiles.delete({ ...scope, itemFileId }), "sdk item file delete");
  });
  forgetArtifact("files", itemFileId);
  record("sdk", "itemFiles.delete", { itemFileId });
}

async function cliSweep() {
  const bin = liveBuilds.cliBin;
  if (!bin) {
    throw new Error("CLI build failed. Run `cd cli && go build ./cmd/plaky115` before live sweep.");
  }
  const env = { ...process.env, PLAKY115_API_KEY: apiKey };
  const doctor = await runCLIParsed(bin, ["doctor", "--check", "--format", "json"], env);
  if (doctor?.apiKeyAccepted !== true) throw new Error("cli doctor --check did not report an accepted key");
  record("cli", "doctor --check", { accepted: true });
  record("cli", "raw list-spaces", await runCLI(bin, ["raw", "list-spaces", "--page-size", "5"], env, { jsonHead: true }));
  record("cli", "raw list-boards", await runCLI(bin, ["raw", "list-boards", "--space-id", spaceId, "--page-size", "5"], env, { jsonHead: true }));
  record("cli", "fields-list", await runCLI(bin, ["fields-list", "--space-id", spaceId, "--board-id", boardId], env, { jsonHead: true }));
  record("cli", "items-create-simple --dry-run", await runCLI(bin, ["items-create-simple", "--space-id", spaceId, "--board-id", boardId, "--title", smokeTitle("cli-dry"), "--dry-run"], env));
  const title = smokeTitle("cli-item");
  const itemId = idOf(await runCLIParsed(bin, ["items-create-simple", "--space-id", spaceId, "--board-id", boardId, "--title", title], env));
  if (itemId === undefined) throw new Error("cli item create response is missing an ID");
  trackArtifact(ledger, "items", { id: String(itemId), title, surface: "cli", operation: "createItem" });
  await cliItemFileSweep(bin, env, itemId);
  const content = smokeText("cli-comment");
  const commentId = idOf(await runCLIParsed(bin, ["comments-add", "--space-id", spaceId, "--board-id", boardId, "--item-id", String(itemId), "--text", content], env));
  if (commentId === undefined) throw new Error("cli comment create response is missing an ID");
  trackCreatedComment(itemId, commentId, "cli", "comments-add", content);
  record("cli", "comments-add", { commentId });
  record("cli", "comments-thread", await runCLI(bin, ["comments-thread", "--space-id", spaceId, "--board-id", boardId, "--item-id", itemId], env, { jsonHead: true }));
  record("cli", "reactions-replace --dry-run", await runCLI(bin, ["reactions-replace", "--space-id", spaceId, "--board-id", boardId, "--item-id", itemId, "--comment-id", String(commentId), "--body", "{\"reactions\":[{\"value\":\"1f44d\"}]}", "--dry-run"], env));
  await cliItemWriteSweep(bin, env, itemId, commentId);
  await cliItemGroupSweep(bin, env, itemId);
}

async function cliItemGroupSweep(bin, env, itemId) {
  const base = ["--space-id", spaceId, "--board-id", boardId];
  const listed = await runCLIParsed(bin, ["item-groups-list", ...base], env);
  if (!Array.isArray(listed)) throw new Error("cli itemGroups.list must return an array");
  record("cli", "itemGroups.list", { count: listed.length });

  const title = smokeTitle("cli-group");
  const created = await runCLIParsed(bin, ["item-groups-create", ...base, "--title", title, "--color", "#3366FF", "--ranking", "0|hzzzzz:"], env);
  const groupId = idOf(created);
  if (groupId === undefined) throw new Error("cli item group create response is missing an ID");
  trackArtifact(ledger, "groups", { id: String(groupId), title, surface: "cli", operation: "itemGroups.create" });
  record("cli", "itemGroups.create", { itemGroupId: groupId });
  const current = await runCLIParsed(bin, ["raw", "get-item-group", ...base, "--item-group-id", String(groupId)], env);
  record("cli", "itemGroups.get", { itemGroupId: groupId });
  await runCLIParsed(bin, [
    "raw", "update-item-group", ...base, "--item-group-id", String(groupId), "--body",
    JSON.stringify({
      title: smokeTitle("cli-group-updated"),
      color: current?.color ?? "#3366FF",
      ranking: current?.ranking ?? "0|hzzzzz:",
    }),
  ], env);
  record("cli", "itemGroups.update", { itemGroupId: groupId });
  const item = [...base, "--item-id", String(itemId)];
  await probeItemWorkflows("cli", itemId, groupId, {
    move: () => runCLIParsed(bin, ["items-move-to-group", ...item, "--item-group-id", String(groupId)], env),
    clear: async () => assertOkReceipt(await runCLIParsed(bin, ["items-override-subscriptions", ...item, "--clear", "--confirm"], env), "cli override subscriptions"),
    read: () => runCLIParsed(bin, ["items-get-subscriptions", ...item], env),
    remove: async () => assertOkReceipt(await runCLIParsed(bin, ["raw", "delete-item", ...item, "--confirm", "--json"], env), "cli delete item"),
  });
  await deleteTrackedItemGroupWithVerification(groupId, async () => {
    assertOkReceipt(await runCLIParsed(bin, ["raw", "delete-item-group", ...base, "--item-group-id", String(groupId), "--confirm", "--json"], env), "cli item group delete");
  });
  forgetArtifact("groups", groupId);
  record("cli", "itemGroups.delete", { itemGroupId: groupId });

  const archiveTitle = smokeTitle("cli-group-archive");
  const archiveGroup = await runCLIParsed(bin, ["item-groups-create", ...base, "--title", archiveTitle, "--color", "#3366FF", "--ranking", "0|hzzzzz:"], env);
  const archiveId = idOf(archiveGroup);
  if (archiveId === undefined) throw new Error("cli archive-group create response is missing an ID");
  trackArtifact(ledger, "groups", { id: String(archiveId), title: archiveTitle, surface: "cli", operation: "itemGroups.archive" });
  assertOkReceipt(await runCLIParsed(bin, ["item-groups-archive", ...base, "--item-group-id", String(archiveId), "--confirm"], env), "cli item group archive");
  record("cli", "itemGroups.archive", { itemGroupId: archiveId });
  try {
    await deleteTrackedItemGroupWithVerification(archiveId, async () => {
      assertOkReceipt(await runCLIParsed(bin, ["raw", "delete-item-group", ...base, "--item-group-id", String(archiveId), "--confirm", "--json"], env), "cli archived item group delete");
    });
    forgetArtifact("groups", archiveId);
  } catch (error) {
    throw archivedGroupDeletionError(archiveId, error);
  }
}

async function cliItemWriteSweep(bin, env, itemId, commentId) {
  const base = ["--space-id", spaceId, "--board-id", boardId];
  const item = [...base, "--item-id", String(itemId)];
  const comment = [...item, "--item-comment-id", String(commentId)];
  const dir = mkdtempSync(join(tmpdir(), "plaky-sweep-"));
  const file = join(dir, "input.json");
  const bulkUpdate = async (flags, status, attempted) => {
    const rows = await runCLIParsed(bin, ["items-bulk-update", "--file", file, ...flags], env);
    const [row] = Array.isArray(rows) ? rows : [];
    if (rows.length !== 1 || row.status !== status || row.attempted !== attempted || row.mayHaveCommitted !== false
      || String(row.itemId) !== String(itemId)) {
      throw new Error(`cli items-bulk-update did not return one ${status} row`);
    }
    return { receipts: rows.length };
  };
  try {
    await probeItemWrites("cli", itemId, commentId, {
      observesEmptyDeleteBody: false,
      readBoardFields: async () => (await runCLIParsed(bin, ["raw", "get-board", ...base], env))?.fields,
      readItem: () => runCLIParsed(bin, ["raw", "get-item", ...item], env),
      updateField: (key, body) => runCLIParsed(bin, ["raw", "update-item-field", ...item, "--item-field-key", key, "--body", JSON.stringify(body)], env),
      updateFields: (body) => runCLIParsed(bin, ["raw", "update-item-fields", ...item, "--body", JSON.stringify(body)], env),
      rejectFields: async (body) => {
        const result = await dispatchCLI(bin, ["raw", "update-item-fields", ...item, "--body", JSON.stringify(body), "--json"], env);
        let failure;
        try { failure = parseLiveJSON(result.stderr ?? "")?.error; } catch { failure = undefined; }
        if (result.status === 0 || failure?.category !== "api" || failure.status !== 400) {
          throw new Error("cli did not report the rejected field update as a machine-readable HTTP 400");
        }
      },
      updateComment: (text) => runCLIParsed(bin, ["raw", "update-item-comment", ...comment, "--body", JSON.stringify({ text })], env),
      readComments: () => runCLIParsed(bin, ["comments-thread", ...item], env),
      replaceReactions: async (reactions) => {
        const body = JSON.stringify({ reactions });
        if (reactions.length === 0) return runCLIParsed(bin, ["raw", "replace-comment-reactions", ...comment, "--body", body], env);
        const replaced = await runCLIParsed(bin, ["reactions-replace", ...item, "--comment-id", String(commentId), "--body", body], env);
        record("cli", "reactions-replace", { commentId });
        return replaced;
      },
      deleteComment: async () => {
        assertOkReceipt(await runCLIParsed(bin, ["raw", "delete-item-comment", ...comment, "--confirm", "--json"], env), "cli comment delete");
      },
      curated: {
        dryRunName: "items-bulk-update --dry-run",
        executeName: "items-bulk-update",
        preview: (body) => {
          writeFileSync(file, JSON.stringify([{ spaceId, boardId, itemId: String(itemId), body }]));
          return bulkUpdate(["--dry-run"], "dry-run", false);
        },
        execute: (body) => {
          writeFileSync(file, `${JSON.stringify({ spaceId, boardId, itemId: String(itemId), body })}\r\n`);
          return bulkUpdate(["--requests-per-minute", "600"], "completed", true);
        },
      },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function cliItemFileSweep(bin, env, itemId) {
  const base = ["--space-id", spaceId, "--board-id", boardId, "--item-id", String(itemId)];
  const fixture = createTextFixture(runMarker, "cli");
  const uploaded = await runCLIParsed(bin, [
    "item-files-upload", ...base, "--file", "-", "--filename", fixture.fileName, "--content-type", fixture.contentType,
  ], env, { input: fixture.bytes });
  const itemFileId = idOf(uploaded);
  if (itemFileId === undefined) throw new Error("cli item file upload response is missing an ID");
  trackArtifact(ledger, "files", { itemId: String(itemId), id: String(itemFileId), name: fixture.fileName, surface: "cli", operation: "itemFiles.upload" });
  record("cli", "itemFiles.upload", { itemFileId });
  const files = assertBareFileList(await runCLIParsed(bin, ["item-files-list", ...base], env), "cli itemFiles.list");
  record("cli", "itemFiles.list", { count: files.length });
  await runCLIParsed(bin, ["raw", "get-item-file", ...base, "--item-file-id", String(itemFileId)], env);
  record("cli", "itemFiles.get", { itemFileId });
  const download = await runCLIParsed(bin, ["item-files-download-link", ...base, "--item-file-id", String(itemFileId)], env);
  record("cli", "itemFiles.download", summarizeDownloadLink(download));
  await runCLIParsed(bin, [
    "raw", "update-item-file", ...base, "--item-file-id", String(itemFileId), "--body",
    JSON.stringify({ name: `${runMarker}updated-cli.txt`, description: smokeText("cli-file-description") }),
  ], env);
  record("cli", "itemFiles.update", { itemFileId });
  await attemptProbeMutation("files", itemFileId, async () => {
    assertOkReceipt(await runCLIParsed(bin, ["raw", "delete-item-file", ...base, "--item-file-id", String(itemFileId), "--confirm", "--json"], env), "cli item file delete");
  });
  forgetArtifact("files", itemFileId);
  record("cli", "itemFiles.delete", { itemFileId });
}

function assertOkReceipt(value, label) {
  if (!value || value.ok !== true) {
    const error = new Error(`${label} must return an ok receipt for a void operation`);
    const status = value?.error?.status ?? value?.status;
    if (Number.isInteger(status)) error.status = status;
    throw error;
  }
  return value;
}

function archivedGroupDeletionError(artifactId, cause) {
  const error = new Error("archived item group could not be deleted; stop before another live run", { cause });
  error.artifactId = artifactId;
  return error;
}

async function mcpSweep() {
  const bin = liveBuilds.mcpBin;
  if (!bin) {
    throw new Error("MCP server bin missing. Run `npm --prefix mcp-server run build` before live sweep.");
  }
  for (const mode of ["curated", "generated", "all"]) {
    const env = { ...process.env, PLAKY115_API_KEY: apiKey };
    const r = spawnSync("node", [bin, "--mode", mode, "--help"], { encoding: "utf8", env });
    record("mcp", `boot --mode ${mode} --help`, { status: r.status, stdoutLines: r.stdout.split("\n").length });
    if (r.status !== 0) {
      throw new Error(`mcp boot --mode ${mode} failed: ${redact((r.stderr ?? "").slice(0, 200))}`);
    }
  }

  if (!liveBuilds.sdkBuilt) {
    throw new Error("SDK build missing for MCP tool execution. Run `npm --prefix sdk run build` before live sweep.");
  }

  const originalFetch = globalThis.fetch;
  globalThis.fetch = probeFetch;
  try {
    const { client, handle } = await createMcpHarness();
    try {
      await probeMcp(client);
    } finally {
      await handle.close();
      await client.close();
    }
  } finally {
    await Promise.allSettled(pendingFetches);
    globalThis.fetch = originalFetch;
  }
}

async function probeMcp(client) {
  const docs = await invokeMcpTool(client, "plaky_search_docs", { query: "items", limit: 3 });
  record("mcp", "tool plaky_search_docs", { hits: Array.isArray(docs?.hits) ? docs.hits.length : undefined });

  const plan = await invokeMcpTool(client, "plaky_plan_mutation", {
    workflowId: "items.create",
    input: { spaceId, boardId, body: { title: smokeTitle("mcp-plan") } },
  });
  record("mcp", "tool plaky_plan_mutation", { dryRun: plan?.dryRun === true });

  const searched = await invokeMcpTool(client, "plaky_execute_read_workflow", {
    workflowId: "items.search",
    input: { space: spaceId, board: boardId, query: "smoke", limit: 5 },
  });
  record("mcp", "tool plaky_execute_read_workflow items.search", { count: searched?.data?.length ?? 0 });

  const spaces = await invokeMcpTool(client, "plaky_list_spaces", { pageSize: 5 });
  record("mcp", "tool plaky_list_spaces", { count: spaces?.data?.length ?? 0 });
  await invokeMcpTool(client, "plaky_get_space", { spaceId });
  record("mcp", "tool plaky_get_space");
  const boards = await invokeMcpTool(client, "plaky_list_boards", { spaceId, pageSize: 5 });
  record("mcp", "tool plaky_list_boards", { count: boards?.data?.length ?? 0 });
  await invokeMcpTool(client, "plaky_get_board", { spaceId, boardId });
  record("mcp", "tool plaky_get_board");
  const described = await invokeMcpTool(client, "plaky_execute_read_workflow", { workflowId: "boards.describe", input: { spaceId, boardId } });
  if (!Array.isArray(described?.fields) || !Array.isArray(described?.groups)) throw new Error("mcp boards.describe must return the fields and groups");
  record("mcp", "tool plaky_execute_read_workflow boards.describe", { fields: described.fields.length, groups: described.groups.length });
  const items = await invokeMcpTool(client, "plaky_list_items", { spaceId, boardId, pageSize: 5 });
  record("mcp", "tool plaky_list_items", { count: items?.data?.length ?? 0 });

  const itemTitle = smokeTitle("mcp-raw");
  const created = await invokeMcpTool(client, "plaky_create_item", {
    spaceId,
    boardId,
    body: { title: itemTitle },
  });
  const itemId = idOf(created);
  if (itemId === undefined) throw new Error("mcp item create response is missing an ID");
  trackArtifact(ledger, "items", { id: String(itemId), title: itemTitle, surface: "mcp", operation: "plaky_create_item" });
  record("mcp", "tool plaky_create_item", { itemId });

  await invokeMcpTool(client, "plaky_get_item", { spaceId, boardId, itemId });
  record("mcp", "tool plaky_get_item");
  const read = await invokeMcpTool(client, "plaky_execute_read_workflow", { workflowId: "items.get", input: { spaceId, boardId, itemId } });
  if (String(read?.id) !== String(itemId)) throw new Error("mcp items.get must return the requested item");
  record("mcp", "tool plaky_execute_read_workflow items.get");

  const content = smokeText("mcp-comment");
  const comment = await invokeMcpTool(client, "plaky_create_item_comment", {
    spaceId,
    boardId,
    itemId,
    body: { text: content },
  });
  const commentId = idOf(comment);
  trackCreatedComment(itemId, commentId, "mcp", "plaky_create_item_comment", content);
  record("mcp", "tool plaky_create_item_comment", { commentId });

  const comments = await invokeMcpTool(client, "plaky_list_item_comments", { spaceId, boardId, itemId });
  record("mcp", "tool plaky_list_item_comments", { count: comments?.data?.length ?? 0 });

  await mcpItemFileSweep(client, itemId);
  await mcpItemWriteSweep(client, itemId, itemTitle, commentId);

  await mcpItemGroupSweep(client, itemId);
}

async function mcpItemGroupSweep(client, itemId) {
  const scope = { spaceId, boardId };
  const listed = await invokeMcpTool(client, "plaky_list_item_groups", { ...scope, page: 1, pageSize: 200 });
  if (!listed || !Array.isArray(listed.data)) throw new Error("mcp itemGroups.list must return a structured data envelope");
  record("mcp", "itemGroups.list", { count: listed.data.length });

  const title = smokeTitle("mcp-group");
  const created = await invokeMcpTool(client, "plaky_create_item_group", {
    ...scope,
    body: { title, color: "#3366FF", ranking: "0|hzzzzz:" },
  });
  const groupId = idOf(created);
  if (groupId === undefined) throw new Error("mcp item group create response is missing an ID");
  trackArtifact(ledger, "groups", { id: String(groupId), title, surface: "mcp", operation: "itemGroups.create" });
  record("mcp", "itemGroups.create", { itemGroupId: groupId });
  const current = await invokeMcpTool(client, "plaky_get_item_group", { ...scope, itemGroupId: groupId });
  record("mcp", "itemGroups.get", { itemGroupId: groupId });
  await invokeMcpTool(client, "plaky_update_item_group", {
    ...scope,
    itemGroupId: groupId,
    body: {
      title: smokeTitle("mcp-group-updated"),
      color: current?.color ?? "#3366FF",
      ranking: current?.ranking ?? "0|hzzzzz:",
    },
  });
  record("mcp", "itemGroups.update", { itemGroupId: groupId });
  const item = { ...scope, itemId };
  const mutate = async (workflowId, input) => {
    const receipt = await invokeMcpTool(client, "plaky_execute_mutation_workflow", { workflowId, input, dryRun: false });
    if (receipt?.status !== "completed") throw new Error(`Incomplete MCP workflow: ${workflowId}`);
    return receipt.result;
  };
  await probeItemWorkflows("mcp", itemId, groupId, {
    move: () => mutate("items.moveToGroup", { ...item, itemGroupId: groupId }),
    clear: async () => assertOkReceipt(await mutate("items.overrideSubscriptions", { ...item, userIds: [], teamIds: [] }), "mcp override subscriptions"),
    read: () => invokeMcpTool(client, "plaky_execute_read_workflow", { workflowId: "items.getSubscriptions", input: item }),
    remove: async () => assertOkReceipt(await invokeMcpTool(client, "plaky_delete_item", item), "mcp delete item"),
  });
  await deleteTrackedItemGroupWithVerification(groupId, async () => {
    assertOkReceipt(await invokeMcpTool(client, "plaky_delete_item_group", { ...scope, itemGroupId: groupId }), "mcp item group delete");
  });
  forgetArtifact("groups", groupId);
  record("mcp", "itemGroups.delete", { itemGroupId: groupId });

  const archiveTitle = smokeTitle("mcp-group-archive");
  const archiveGroup = await invokeMcpTool(client, "plaky_create_item_group", { ...scope, body: { title: archiveTitle, color: "#3366FF", ranking: "0|hzzzzz:" } });
  const archiveId = idOf(archiveGroup);
  if (archiveId === undefined) throw new Error("mcp archive-group create response is missing an ID");
  trackArtifact(ledger, "groups", { id: String(archiveId), title: archiveTitle, surface: "mcp", operation: "itemGroups.archive" });
  assertOkReceipt(await invokeMcpTool(client, "plaky_archive_item_group", { ...scope, itemGroupId: archiveId }), "mcp item group archive");
  record("mcp", "itemGroups.archive", { itemGroupId: archiveId });
  try {
    await deleteTrackedItemGroupWithVerification(archiveId, async () => {
      assertOkReceipt(await invokeMcpTool(client, "plaky_delete_item_group", { ...scope, itemGroupId: archiveId }), "mcp archived item group delete");
    });
    forgetArtifact("groups", archiveId);
  } catch (error) {
    throw archivedGroupDeletionError(archiveId, error);
  }
}

async function mcpItemWriteSweep(client, itemId, itemTitle, commentId) {
  const boardPath = `/v1/public/spaces/${spaceId}/boards/${boardId}`;
  const item = { spaceId, boardId, itemId };
  const comment = { ...item, itemCommentId: commentId };
  const workflowId = "items.updateFields";
  const assertPlan = (plan) => {
    const updates = plan?.input?.updates;
    if (plan?.dryRun !== true || plan.writeCount !== 1 || !Array.isArray(updates) || updates.length !== 1
      || String(updates[0]?.itemId) !== String(itemId)) {
      throw new Error("mcp items.updateFields did not return a one-write plan for the exact item");
    }
    return plan.input;
  };
  let plannedInput;
  let findsItemFields;
  let readsItemFields = false;
  const rawOf = (result, tool) => {
    if (!result?.raw || typeof result.raw !== "object") throw new Error(`mcp ${tool} with includeRaw did not return its payload`);
    return result.raw;
  };
  const storedFields = (result, tool) => {
    const { fields } = rawOf(result, tool);
    if (!Array.isArray(fields)) throw new Error(`mcp ${tool} with includeRaw did not return the item's fields`);
    return fields;
  };
  const updateStored = async (tool, input, expected) => {
    const fields = storedFields(await invokeMcpTool(client, tool, { ...item, ...input, includeRaw: true }), tool);
    for (const [key, value] of Object.entries(expected)) {
      if (!Object.is(fields.find(entry => entry?.key === key)?.value, value)) {
        throw new Error(`mcp ${tool} did not return the stored field value`);
      }
    }
  };
  await probeItemWrites("mcp", itemId, commentId, {
    observesEmptyDeleteBody: false,
    readBoardFields: async () => {
      const board = await invokeMcpTool(client, "plaky_get_board", { spaceId, boardId, includeRaw: true });
      if (board?.rawOmitted === true) {
        record("mcp", "tool plaky_get_board fields", { rawOmitted: true }, SKIP_UNSUPPORTED);
        return (await api("GET", boardPath))?.fields;
      }
      const { fields } = rawOf(board, "plaky_get_board");
      record("mcp", "tool plaky_get_board fields", { count: Array.isArray(fields) ? fields.length : 0 });
      return fields;
    },
    readItem: async () => {
      const fields = storedFields(await invokeMcpTool(client, "plaky_get_item", { ...item, includeRaw: true }), "plaky_get_item");
      if (!readsItemFields) record("mcp", "tool plaky_get_item fields", { count: fields.length });
      readsItemFields = true;
      if (findsItemFields !== false) {
        const found = await invokeMcpTool(client, "plaky_find", {
          type: "item", spaceId, boardId, query: itemTitle, limit: 1000, includeRaw: true,
        });
        const raw = Array.isArray(found?.raw?.data) ? found.raw.data.find(entry => String(entry?.id) === String(itemId)) : undefined;
        const available = Array.isArray(raw?.fields);
        if (findsItemFields === undefined) record("mcp", "tool plaky_find item fields", {}, available ? undefined : SKIP_UNSUPPORTED);
        findsItemFields = available;
        const value = (list) => list.find(entry => entry?.key === probeField.key)?.value;
        if (available && !Object.is(value(raw.fields), value(fields))) {
          throw new Error("mcp plaky_find and plaky_get_item disagree on the probe field value");
        }
      }
      return { fields };
    },
    updateField: (key, body) => updateStored("plaky_update_item_field", { itemFieldKey: key, body }, { [key]: body.value }),
    updateFields: (body) => updateStored("plaky_update_item_fields", { body }, {}),
    rejectFields: async (body) => {
      assertDispatchAllowed();
      const result = await client.callTool({ name: "plaky_update_item_fields", arguments: { ...item, body } });
      const failure = result.structuredContent?.error;
      const receipts = Array.isArray(failure?.receipts) ? failure.receipts : [];
      if (result.isError !== true || failure?.status !== 400 || failure.retryable !== false || failure.attempted !== true
        || failure.mayHaveCommitted !== false || receipts.length !== 1 || receipts[0].status !== "failed"
        || receipts[0].attempted !== true || receipts[0].mayHaveCommitted !== false) {
        throw new Error("mcp did not report the rejected field update as a failed, attempted, non-retryable receipt");
      }
    },
    updateComment: async (text) => {
      const tool = "plaky_update_item_comment";
      const { updatedAt } = rawOf(await invokeMcpTool(client, tool, { ...comment, body: { text }, includeRaw: true }), tool);
      if (typeof updatedAt !== "string" || updatedAt === "") throw new Error(`mcp ${tool} did not return updatedAt`);
    },
    readComments: async () => rawOf(await invokeMcpTool(client, "plaky_list_item_comments", { ...item, includeRaw: true }), "plaky_list_item_comments"),
    replaceReactions: (reactions) => invokeMcpTool(client, "plaky_replace_comment_reactions", { ...comment, body: { reactions } }),
    deleteComment: async () => {
      assertOkReceipt(await invokeMcpTool(client, "plaky_delete_item_comment", comment), "mcp comment delete");
    },
    curated: {
      dryRunName: "tool plaky_execute_mutation_workflow items.updateFields dryRun",
      executeName: "tool plaky_execute_mutation_workflow items.updateFields",
      preview: async (body) => {
        const { writes } = await countWrites(async () => {
          plannedInput = assertPlan(await invokeMcpTool(client, "plaky_plan_mutation", {
            workflowId, input: { spaceId, boardId, updates: [{ itemId, body }] },
          }));
          assertPlan(await invokeMcpTool(client, "plaky_execute_mutation_workflow", { workflowId, input: plannedInput }));
        });
        if (writes !== 0) throw new Error("mcp items.updateFields dry run dispatched a write");
        return { writes, writeCount: 1 };
      },
      execute: async () => {
        const { result, writes } = await countWrites(() => invokeMcpTool(client, "plaky_execute_mutation_workflow", {
          workflowId, input: plannedInput, dryRun: false,
        }));
        const receipts = Array.isArray(result?.receipts) ? result.receipts : [];
        if (result?.status !== "completed" || receipts.length !== 1 || receipts[0].status !== "completed"
          || receipts[0].targetIds?.itemId !== String(itemId) || writes !== 1) {
          throw new Error("mcp items.updateFields did not return one completed receipt for the exact item");
        }
        return { receipts: receipts.length, writes };
      },
    },
  });
}

async function mcpItemFileSweep(client, itemId) {
  const scope = { spaceId, boardId, itemId };
  const fixture = createTextFixture(runMarker, "mcp");
  const uploaded = await invokeMcpTool(client, "plaky_upload_item_file", {
    ...scope,
    fileBase64: Buffer.from(fixture.bytes).toString("base64"),
    fileName: fixture.fileName,
    contentType: fixture.contentType,
  });
  const itemFileId = idOf(uploaded);
  if (itemFileId === undefined) throw new Error("mcp item file upload response is missing an ID");
  trackArtifact(ledger, "files", { itemId: String(itemId), id: String(itemFileId), name: fixture.fileName, surface: "mcp", operation: "itemFiles.upload" });
  record("mcp", "itemFiles.upload", { itemFileId });
  const files = await invokeMcpTool(client, "plaky_list_item_files", scope);
  if (!files || !Array.isArray(files.data)) throw new Error("mcp itemFiles.list must return a structured data envelope");
  record("mcp", "itemFiles.list", { count: files.data.length });
  await invokeMcpTool(client, "plaky_get_item_file", { ...scope, itemFileId });
  record("mcp", "itemFiles.get", { itemFileId });
  const download = await invokeMcpTool(client, "plaky_get_item_file_download", { ...scope, itemFileId });
  record("mcp", "itemFiles.download", summarizeDownloadLink(download));
  await invokeMcpTool(client, "plaky_update_item_file", {
    ...scope,
    itemFileId,
    body: { name: `${runMarker}updated-mcp.txt`, description: smokeText("mcp-file-description") },
  });
  record("mcp", "itemFiles.update", { itemFileId });
  await attemptProbeMutation("files", itemFileId, async () => {
    assertOkReceipt(await invokeMcpTool(client, "plaky_delete_item_file", { ...scope, itemFileId }), "mcp item file delete");
  });
  forgetArtifact("files", itemFileId);
  record("mcp", "itemFiles.delete", { itemFileId });
}

async function createMcpHarness() {
  const { buildServer } = await import("../mcp-server/esm/server/index.js");
  const { server } = buildServer({ apiKey, serverURL: baseURL, mode: "all", scopes: ["read", "write", "destructive"] });
  return connectMcpServer(server, "plaky115-live");
}

async function invokeMcpTool(client, name, input) {
  assertDispatchAllowed();
  const result = await client.callTool({ name, arguments: input });
  if (result.isError) {
    const error = new Error(`MCP tool failed: ${name}`);
    error.status = result.structuredContent?.error?.status;
    throw error;
  }
  return parseMcpResponse(result);
}

function parseMcpResponse(response) {
  if (response.structuredContent) return response.structuredContent;
  const text = response.content?.[0]?.text ?? "";
  try {
    return text ? parseLiveJSON(text) : undefined;
  } catch {
    return text;
  }
}

async function cleanup() {
  const result = await cleanupOwnedArtifacts({ ledger, adapters: createCleanupAdapters(), attempted: attemptedMutations });
  record("cleanup", "run-owned artifact cleanup", {
    discovered: result.discovered,
    leftovers: result.leftovers,
  });
}

function createCleanupAdapters() {
  return {
    comments: {
      list: listAllComments,
      remove: (artifact) => directRequest("DELETE", `/v1/public/spaces/${spaceId}/boards/${boardId}/items/${artifact.itemId}/comments/${artifact.id}`),
    },
    files: {
      list: listAllFiles,
      remove: (artifact) => directRequest("DELETE", `/v1/public/spaces/${spaceId}/boards/${boardId}/items/${artifact.itemId}/files/${artifact.id}`),
    },
    items: {
      list: listAllItems,
      remove: (artifact) => directRequest("DELETE", `/v1/public/spaces/${spaceId}/boards/${boardId}/items/${artifact.id}`),
    },
    groups: {
      list: listAllGroups,
      remove: (artifact) => deleteItemGroupWithVerification(
        artifact.id,
        () => directRequest("DELETE", `/v1/public/spaces/${spaceId}/boards/${boardId}/item-groups/${artifact.id}`),
      ),
    },
  };
}

async function listAllItems() {
  return collectPages((page) => directRequest("GET", `/v1/public/spaces/${spaceId}/boards/${boardId}/items?page=${page}&pageSize=200`));
}

async function listAllGroups() {
  return collectPages((page) => directRequest("GET", `/v1/public/spaces/${spaceId}/boards/${boardId}/item-groups?page=${page}&pageSize=200`));
}

async function listAllComments() {
  const out = [];
  for (const item of await listAllItems()) {
    const itemId = idOf(item);
    if (itemId === undefined) throw new Error("cleanup item is missing its ID");
    const response = await directRequest("GET", `/v1/public/spaces/${spaceId}/boards/${boardId}/items/${itemId}/comments`);
    for (const comment of assertBareFileList(response, "cleanup list")) out.push({ ...comment, itemId });
  }
  return out;
}

async function listAllFiles() {
  const out = [];
  for (const item of await listAllItems()) {
    const itemId = idOf(item);
    if (itemId === undefined) throw new Error("cleanup item is missing its ID");
    const response = await directRequest("GET", `/v1/public/spaces/${spaceId}/boards/${boardId}/items/${itemId}/files`);
    for (const file of assertBareFileList(response, "cleanup list")) out.push({ ...file, itemId });
  }
  return out;
}

function ensureSDKBuilt() {
  const indexPath = `${root}sdk/esm/index.js`;
  return existsSync(indexPath);
}

function ensureCLIBuilt() {
  const bin = "/tmp/plaky115-live-sweep";
  rmSync(bin, { force: true });
  const r = spawnSync("go", ["build", "-o", bin, "./cmd/plaky115"], { cwd: `${root}cli`, encoding: "utf8" });
  if (r.status !== 0) {
    return null;
  }
  return bin;
}

function ensureMCPBuilt() {
  const bin = `${root}mcp-server/bin/mcp-server.js`;
  return existsSync(bin) ? bin : null;
}

function dispatchCLI(bin, args, env, input) {
  assertDispatchAllowed();
  return new Promise(resolve => {
    const child = execFile(bin, ["--server-url", baseURL, ...args], { encoding: "utf8", env }, (error, stdout, stderr) => {
      resolve({ status: error ? error.code ?? 1 : 0, stdout, stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

async function runCLI(bin, args, env, opts = {}) {
  const r = await dispatchCLI(bin, args, env);
  if (r.status !== 0) {
    throw new Error(`CLI ${args.join(" ")} failed: ${redact((r.stderr ?? "").slice(0, 200))}`);
  }
  const stdout = r.stdout ?? "";
  if (opts.jsonHead) {
    try {
      const parsed = parseLiveJSON(stdout);
      const sample = Array.isArray(parsed) ? parsed.slice(0, 2) : Array.isArray(parsed?.data) ? parsed.data.slice(0, 2) : parsed;
      return { status: 0, sample };
    } catch {
      return { status: 0, stdoutHead: stdout.slice(0, 200) };
    }
  }
  return { status: 0, stdoutLen: stdout.length };
}

async function runCLIParsed(bin, args, env, options = {}) {
  const r = await dispatchCLI(bin, args, env, options.input);
  if (r.status !== 0) {
    const stderr = r.stderr ?? "";
    const error = new Error(`CLI ${args.join(" ")} failed: ${redact(stderr.slice(0, 200))}`);
    const status = Number(/status=(\d{3})/.exec(stderr)?.[1]);
    if (Number.isInteger(status)) error.status = status;
    throw error;
  }
  try {
    return parseLiveJSON(r.stdout ?? "");
  } catch (error) {
    throw new Error(`CLI ${args.join(" ")} did not return JSON`, { cause: error });
  }
}

function printSummary() {
  const tracked = Object.values(ledger).filter(Array.isArray).reduce((count, entries) => count + entries.length, 0);
  console.log(serializeLiveSummary(summary, tracked));
}

function idOf(value) {
  if (value && typeof value === "object") {
    if ("id" in value) {
      const id = value.id;
      if (typeof id === "number" && Number.isSafeInteger(id) && id >= 0) return id;
      if (typeof id === "string" && /^(0|[1-9]\d{0,18})$/.test(id) && BigInt(id) <= 9223372036854775807n) return id;
      throw new Error("Invalid artifact ID");
    }
    if ("data" in value) return idOf(value.data);
  }
  return undefined;
}

function maskedEmail(email) {
  if (typeof email !== "string" || !email.includes("@")) return undefined;
  const [user, host] = email.split("@");
  const head = user.slice(0, 1);
  return `${head}***@${host}`;
}
