#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { isCanonicalInt64Id, normalizePlakyBaseURL, summarizeDownloadLink } from "./live/contracts.mjs";
import { MAX_LIVE_RESPONSE_BYTES, readBoundedLiveJSON } from "./live/http.mjs";

import expectedContract from "../openapi/plaky115-expected-operations.json" with { type: "json" };
import metadata from "../openapi/plaky115-operation-metadata.json" with { type: "json" };

const require = createRequire(new URL("../sdk/package.json", import.meta.url));
const Ajv = require("@redocly/ajv/dist/2020").default;
const contract = require("js-yaml").load(readFileSync(new URL("../openapi/plaky115-dx.openapi.yaml", import.meta.url), "utf8"));
const validators = new Map();
const ajv = new Ajv({ strict: false, validateFormats: false });
ajv.addKeyword({
  keyword: "exactInt64",
  validate: (_, value) => {
    if (typeof value === "number") return Number.isSafeInteger(value);
    if (typeof value !== "string" || value.length > 20 || !/^(0|-?[1-9]\d*)$/.test(value)) return false;
    const integer = BigInt(value);
    return BigInt.asIntN(64, integer) === integer;
  },
});
const components = JSON.parse(JSON.stringify(contract.components, (_, value) =>
  value?.type === "integer" && value.format === "int64"
    ? { ...value, type: ["integer", "string"], exactInt64: true }
    : value));
for (const { operationId, method, path, success } of metadata.operations) {
  if (method !== "GET") continue;
  for (const status of success.statuses ?? [success.status]) {
    const schema = contract.paths[path].get.responses[status].content[success.mediaType].schema;
    validators.set(`${operationId}:${status}`, ajv.compile({ components, allOf: [schema] }));
  }
}

const expectedReads = expectedContract.operations.filter(({ method }) => method === "GET").map(({ operationId }) => operationId).sort();

export function buildReadOperations(ids = {}) {
  return expectedContract.operations.filter(op => op.method === "GET").map(({ operationId, method, path }) => {
    const params = {};
    const resolved = path.replace(/\{([^}]+)\}/g, (_, key) => {
      const value = ids[key];
      if (value !== undefined && !isCanonicalInt64Id(value)) throw new Error(`invalid ${key}`);
      params[key] = value === undefined ? undefined : String(value);
      return params[key] ?? "";
    });
    return { operationId, method, params, path: Object.values(params).includes(undefined) ? null : resolved };
  });
}

export async function callSdkRead(client, { operationId, params }) {
  const methods = {
    listSpaces: () => client.spaces.list(),
    getSpace: () => client.spaces.get(params.spaceId),
    listBoards: () => client.boards.list(params),
    getBoard: () => client.boards.get(params),
    listItemGroups: () => client.itemGroups.list(params),
    getItemGroup: () => client.itemGroups.get(params),
    listItems: () => client.items.list(params),
    getItem: () => client.items.get(params),
    listSubitems: () => client.items.listSubitems(params),
    listItemComments: async () => (await client.comments.list(params)).data,
    getSubscriptions: () => client.items.getSubscriptions(params),
    listItemFiles: () => client.itemFiles.list(params),
    getItemFile: () => client.itemFiles.get(params),
    getItemFileDownload: () => client.itemFiles.getDownload(params),
    listTeams: () => client.teams.list(),
    getTeam: () => client.teams.get(params.teamId),
    listUsers: () => client.users.list(),
    getCurrentUser: () => client.users.me(),
  };
  return methods[operationId]();
}

function validateRead(operationId, data, status) {
  const validate = validators.get(`${operationId}:${status}`);
  if (!validate || !validate(data)) throw new Error(`invalid ${operationId} response`);
  if (Array.isArray(data?.data) && !data.data.length && data.hasMore) throw new Error("empty page advertises more results");
  if (operationId === "getItemFileDownload") summarizeDownloadLink(data);
}

export async function runSurface(surface, operations, call, emit = console.log) {
  const records = [];
  for (const operation of operations) {
    if (!operation.path) {
      const record = { surface, operationId: operation.operationId, status: "SKIP_PREREQUISITE" };
      records.push(record); emit(JSON.stringify(record)); continue;
    }
    try {
      const { data, status } = await call(operation);
      validateRead(operation.operationId, data, status);
      const record = { surface, operationId: operation.operationId, status: "PASS", httpStatus: status, ...safeCounts(data) };
      records.push(record); emit(JSON.stringify(record));
    } catch (error) {
      const httpStatus = Number.isInteger(error?.status) ? error.status : undefined;
      const record = { surface, operationId: operation.operationId, status: "FAIL", ...(httpStatus ? { httpStatus } : {}) };
      records.push(record); emit(JSON.stringify(record));
    }
  }
  return records;
}

export function validateSurfaceCoverage(records) {
  const reads = records.map(({ operationId }) => operationId).sort();
  if (reads.length !== expectedReads.length || reads.some((id, index) => id !== expectedReads[index])) {
    throw new Error(`read sweep must account for all ${expectedReads.length} documented GET operations exactly once`);
  }
  if (records.some((record) => !["PASS", "SKIP_PREREQUISITE"].includes(record.status))) throw new Error("read sweep contains failed operations");
  const skipped = records.filter((record) => record.status === "SKIP_PREREQUISITE").map((record) => record.operationId).sort();
  if (skipped.length !== 0 && JSON.stringify(skipped) !== JSON.stringify(["getItemFile", "getItemFileDownload"])) {
    throw new Error("read sweep may skip only getItemFile and getItemFileDownload together");
  }
  if (skipped.length && !records.some(r => r.operationId === "listItemFiles" && r.status === "PASS" && r.itemCount === 0)) {
    throw new Error("file skips require a validated empty file list");
  }
  return records;
}

function safeCounts(data) {
  if (Array.isArray(data)) return { itemCount: data.length };
  if (Array.isArray(data?.data)) return { itemCount: data.data.length, ...(typeof data.hasMore === "boolean" ? { hasMore: data.hasMore } : {}) };
  return {};
}

export async function discover(call, env = process.env) {
  const ids = {};
  for (const [key, value] of Object.entries({ spaceId: env.PLAKY115_READ_SPACE_ID, boardId: env.PLAKY115_READ_BOARD_ID, itemId: env.PLAKY115_READ_ITEM_ID })) {
    if (value) {
      if (!isCanonicalInt64Id(value)) throw new Error(`invalid starting ${key}`);
      ids[key] = value;
    }
  }
  for (const [key, operationId] of [
    ["spaceId", "listSpaces"], ["boardId", "listBoards"], ["itemId", "listItems"],
    ["itemGroupId", "listItemGroups"], ["itemFileId", "listItemFiles"], ["teamId", "listTeams"],
  ]) {
    if (ids[key] !== undefined) continue;
    const operation = buildReadOperations(ids).find(op => op.operationId === operationId);
    if (!operation.path) continue;
    const { data, status } = await call(operation);
    validateRead(operationId, data, status);
    const entries = Array.isArray(data) ? data : data.data;
    if (!entries.length) continue;
    if (!isCanonicalInt64Id(entries[0]?.id)) throw new Error(`invalid discovered ${key}`);
    ids[key] = String(entries[0].id);
  }
  return ids;
}

async function main() {
  const { PlakyClient } = await import("../sdk/esm/index.js");
  const apiKey = process.env.PLAKY115_API_KEY ?? process.env.PLAKY115_API_KEY_AUTH;
  if (typeof apiKey !== "string" || apiKey.trim().length < 8) throw new Error("a Plaky API key is required through the environment");
  const serverURL = normalizePlakyBaseURL(process.env.PLAKY115_BASE_URL ?? "https://api.plaky.com");
  const apiCall = async ({ method, path }) => {
    const response = await fetch(new URL(path, `${serverURL}/`), { method, headers: { "X-API-Key": apiKey, Accept: "application/json" }, redirect: "error" });
    const data = await boundedJson(response);
    if (!response.ok) throw Object.assign(new Error("Plaky read failed"), { status: response.status });
    return { data, status: response.status };
  };
  const ids = await discover(apiCall);
  const operations = buildReadOperations(ids);
  let status;
  let expectedPath;
  const client = new PlakyClient({
    apiKey, serverURL, maxResponseBytes: MAX_LIVE_RESPONSE_BYTES,
    fetch: async (input, init) => {
      const url = new URL(input);
      if (init.method !== "GET" || url.origin !== new URL(serverURL).origin || url.pathname !== expectedPath) {
        throw new Error("SDK read did not target the expected GET operation");
      }
      const response = await fetch(input, init);
      status = response.status;
      return response;
    },
  });
  const sdkCall = async operation => {
    status = undefined;
    expectedPath = operation.path;
    const data = await callSdkRead(client, operation);
    return { data, status };
  };
  const api = await runSurface("api", operations, apiCall);
  const sdk = await runSurface("sdk", operations, sdkCall);
  validateSurfaceCoverage(api);
  validateSurfaceCoverage(sdk);
}

async function boundedJson(response) {
  return readBoundedLiveJSON(response);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
