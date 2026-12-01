import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PlakyClient,
  UploadValidationError,
  normalizeBase64UploadPlan,
  normalizeBlobUploadPlan,
  normalizeItemCreatePlan,
  normalizeItemGroupCreatePlan,
  normalizeItemGroupUpdatePlan,
  normalizeItemUpdateFieldsPlan,
} from "../esm/index.js";

test("item plans canonicalize exact IDs and keep empty field updates valid", () => {
  const create = normalizeItemCreatePlan({ spaceId: 1, boardId: "9007199254740992", body: {} });
  assert.deepEqual(create.targetIds, { spaceId: "1", boardId: "9007199254740992" });
  assert.deepEqual(create.body, {});
  assert.equal(create.requiresLiveResolution, false);

  const update = normalizeItemUpdateFieldsPlan({ spaceId: 1, boardId: 2, itemId: "9007199254740993", body: {} });
  assert.equal(update.targetIds.itemId, "9007199254740993");
});

test("group plans reject missing or incomplete required fields locally", () => {
  assert.throws(() => normalizeItemGroupCreatePlan({ spaceId: 1, boardId: 2, body: { title: "Backlog" } }), /body.color/);
  assert.throws(() => normalizeItemGroupUpdatePlan({
    spaceId: 1,
    boardId: 2,
    itemGroupId: 3,
    body: { title: "Backlog", ranking: "m" },
  }), /body.color/);
});

test("base64 upload plans hash decoded bytes without retaining base64", async () => {
  const normalized = await normalizeBase64UploadPlan({
    spaceId: 1,
    boardId: 2,
    itemId: 3,
    upload: { fileBase64: "aGVsbG8=", fileName: "double..dot.txt", contentType: "text/plain; charset=utf-8" },
  });
  assert.equal(normalized.plan.upload?.decodedBytes, 5);
  assert.equal(normalized.plan.upload?.sha256, "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  assert.equal("fileBase64" in normalized.plan.body, false);
});

test("an upload plan states the media type that is sent, which a Blob carries in lower case", async () => {
  const ids = { spaceId: 1, boardId: 2, itemId: 3 };
  const contentType = 'Text/Plain; Note="A b"';
  const sent = 'text/plain;note="a b"';
  const base64 = await normalizeBase64UploadPlan({ ...ids, upload: { fileBase64: "aGVsbG8=", fileName: "a.txt", contentType } });
  assert.deepEqual([base64.plan.upload?.mediaType, base64.upload.mediaType], [sent, sent]);
  const parts = [];
  const client = new PlakyClient({
    apiKey: "test-key",
    fetch: async (_url, init) => {
      parts.push(/^content-type: (.*)\r$/im.exec(await new Response(init.body).text())?.[1]);
      return Response.json({ id: 7 }, { status: 201 });
    },
  });
  const file = new Blob(["hello"]);
  const plan = await normalizeBlobUploadPlan({ ...ids, file, fileName: "a.txt", contentType });
  await client.itemFiles.upload({ ...ids, file, fileName: "a.txt", contentType });
  assert.deepEqual([plan.upload?.mediaType, parts], [sent, [sent]]);
});

test("plans expose stable typed validation failures", async () => {
  assert.throws(
    () => normalizeItemCreatePlan({ spaceId: 1, boardId: 2, body: { groupId: 3, groupTitle: "Backlog" } }),
    /cannot both be provided/,
  );
  await assert.rejects(
    normalizeBase64UploadPlan({ spaceId: 1, boardId: 2, itemId: 3, upload: { fileBase64: "aGVsbG8=", fileName: "bad/name" } }),
    (error) => error instanceof UploadValidationError && error.code === "invalid-filename" && error.path === "fileName",
  );
});

test("mutation plans snapshot and freeze nested JSON without freezing caller objects", async () => {
  const field = { children: [{ label: "before" }] };
  const body = { fields: { custom: field }, subscribedUserIds: [] };
  const source = { spaceId: 1, boardId: 2, body };
  const normalized = normalizeItemCreatePlan(source);
  const client = new PlakyClient({ apiKey: "test-api-key", fetch: () => assert.fail("dry run fetched") });
  const dry = await client.items.create({ ...source, dryRun: true });
  field.children[0].label = "after";
  body.subscribedUserIds.push(7);
  for (const plan of [normalized.body, dry.payload.body]) {
    assert.deepEqual(plan.fields.custom.children, [{ label: "before" }]);
    assert.deepEqual(plan.subscribedUserIds, []);
    assert.throws(() => plan.fields.custom.children.push({}), TypeError);
    assert.throws(() => { plan.fields.custom.children[0].label = "change"; }, TypeError);
  }
  assert.equal(Object.isFrozen(dry), true);
  assert.equal(Object.isFrozen(dry.payload), true);
  assert.equal("subscribedTeamIds" in dry.payload.body, false);
});
