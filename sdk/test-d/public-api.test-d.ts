import { expectAssignable, expectNotAssignable, expectError, expectType } from "tsd";
import {
  FolderId,
  dateField, richTextField, linkField, personField, timelineField, describeFields, type FieldDescription, type FieldOption,
  type DryRunPlan, type ExactId, type FieldShape, type DependencyConfiguration, type ItemSubscriptionShape,
  type PersonFieldOutput, type ReactionUser,
  ItemFileId,
  ItemGroupId,
  PlakyClient,
  PlakyApiError,
  PlakyRateLimitError,
  bulkUpdateItems,
  redactRecord,
  readItemChunk,
  readItemExportChunk,
  iterateItemChunks,
  withRetries,
  searchItems,
  searchItemsDetailed,
  type BoardShape,
  type FetchLike,
  type CommentShape,
  type FolderIdType,
  type FolderShape,
  type ItemExpand,
  type ItemFileDownloadShape,
  type ItemFileDeleteParams,
  type ItemFileGetParams,
  type ItemFileIdType,
  type ItemFileListParams,
  type ItemFileShape,
  type ItemFileUpdateBody,
  type ItemFileUpdateParams,
  type ItemFileUploadParams,
  type ItemGroupIdType,
  type ItemGroupCreateBody,
  type ItemGroupCreateParams,
  type ItemGroupGetParams,
  type ItemGroupIteratorParams,
  type ItemGroupListParams,
  type ItemGroupShape,
  type ItemGroupUpdateBody,
  type ItemGroupUpdateParams,
  type ItemGroupDeleteParams,
  type ItemShape,
  type SearchItemsDetailedResult,
  type BoundedChunk,
  type ItemExportChunk,
  type PlakyOpenApiComponents,
  type PlakyOpenApiOperations,
  type PlakyApiResponse,
  type PlakyClientOptions,
  type PlakyRequestOverrides,
  type PagedResult,
  type ResourceRequestOverrides,
  type MutationReceipt,
  type RetryOptions,
  type StrictPagedResult,
  type SpaceExpand,
  type SpaceIdType,
  type SpaceShape,
  type SubitemsBehaviour,
  type TeamShape,
  type TeamShortShape,
  type UserStatus,
  type UserType,
} from "plaky115";

const fetchLike: FetchLike = async (input, init) => fetch(input, init);

const client = new PlakyClient({
  apiKey: async () => "test-api-key",
  fetch: fetchLike,
  headers: async () => ({ "X-Test": "1" }),
  requestsPerMinute: 180,
} satisfies PlakyClientOptions);
expectType<PlakyClient>(client.withOptions({ requestsPerMinute: 90 }));
expectError(new PlakyClient({ apiKey: "test-api-key", requestsPerMinute: "180" }));

const space = await client.spaces.get(1);
expectType<SpaceShape>(space);
expectType<Promise<SpaceShape>>(client.spaces.get(1, { timeoutMs: 5000 }));
expectType<Promise<SpaceShape>>(client.spaces.get({ spaceId: 1, expand: ["board"] }));
await client.spaces.get(1);
await client.spaces.list({ expand: ["board"], pageSize: 100 });

const spaceExpand: SpaceExpand = "board";
expectType<SpaceExpand>(spaceExpand);

const requestOverrides = {
  headers: { "X-Test": "2" },
  maxRetries: 1,
  responseType: "json",
} satisfies PlakyRequestOverrides;
expectAssignable<PlakyRequestOverrides>(requestOverrides);

const resourceOverrides = { timeoutMs: 5_000, maxRetries: 1 } satisfies ResourceRequestOverrides;
expectAssignable<ResourceRequestOverrides>(resourceOverrides);
const readRetryOptions = { kind: "read", maxRetries: 1 } satisfies RetryOptions;
expectAssignable<RetryOptions>(readRetryOptions);
expectType<Promise<string>>(withRetries(async () => "ok", readRetryOptions));
const legacyPage: PagedResult<SpaceShape> = {};
expectAssignable<PagedResult<SpaceShape>>(legacyPage);
expectType<StrictPagedResult<SpaceShape>>(await client.spaces.list());
expectError(client.spaces.get(1, { responseType: "text" }));
expectError(client.items.get({ spaceId: 1, boardId: 2, itemId: 3 }, { responseType: "stream" }));
expectType<Promise<string>>(client.request({ method: "GET", path: "/v1/public/status", responseType: "text" }));

const response = await client.requestWithResponse<{ ok: boolean }>({
  method: "GET",
  path: "/v1/public/spaces",
});
expectType<PlakyApiResponse<{ ok: boolean }>>(response);
expectType<number>(response.status);
expectAssignable<Headers>(response.headers);

try {
  await client.spaces.get(1);
} catch (error) {
  if (error instanceof PlakyRateLimitError) expectType<number | undefined>(error.retryAfterMs);
  if (error instanceof PlakyApiError) expectType<string | undefined>(error.requestId);
}

const comment = await client.comments.create({
  spaceId: 1,
  boardId: 2,
  itemId: 3,
  body: { text: "hello" },
});
expectType<CommentShape>(comment);
expectType<string | undefined>(comment.content);
expectType<string | undefined>(comment.text);

expectType<Promise<ItemShape[]>>(searchItems(client, { space: 1, board: 2, query: "" }));
expectType<Promise<SearchItemsDetailedResult>>(searchItemsDetailed(client, { space: 1, board: 2, query: "", limit: 10 }));
expectType<Promise<BoundedChunk<ItemShape>>>(readItemChunk(client, { space: 1, board: 2, maxItems: 10 }));
expectType<AsyncIterableIterator<BoundedChunk<ItemShape>>>(iterateItemChunks(client, { space: 1, board: 2, maxItems: 10 }));
expectType<Promise<ItemExportChunk>>(readItemExportChunk(client, { space: 1, board: 2, format: "jsonl" }));
expectType<Promise<readonly MutationReceipt[]>>(bulkUpdateItems(client, {
  space: 1,
  board: 2,
  updates: [{ itemId: "9007199254740993", body: {} }],
}));

await client.users.list({ emails: ["a@example.com"], status: "ACTIVE", type: "MEMBER" });
const status: UserStatus = "ACTIVE";
const userType: UserType = "MEMBER";
expectAssignable<UserStatus>(status);
expectAssignable<UserType>(userType);

await client.items.get({ spaceId: 1, boardId: 2, itemId: 3 });
await client.items.get({ spaceId: 1, boardId: 2, itemId: 3, expand: ["fields"] });
await client.items.list({ spaceId: 1, boardId: 2, subitemsBehaviour: "INCLUDE", expand: ["fields"] });
await client.items.listSubitems({ spaceId: 1, boardId: 2, itemId: 3, expand: ["fields"] });
const itemExpand: ItemExpand = "fields";
const goalItemExpand: ItemExpand = "subscriptions";
const subitemsBehaviour: SubitemsBehaviour = "INCLUDE";
expectAssignable<ItemExpand>(itemExpand);
expectAssignable<ItemExpand>(goalItemExpand);
expectAssignable<SubitemsBehaviour>(subitemsBehaviour);

type GeneratedItemExpand = NonNullable<NonNullable<PlakyOpenApiOperations["listItems"]["parameters"]["query"]>["expand"]>[number];
expectAssignable<GeneratedItemExpand>(itemExpand);
expectAssignable<ItemExpand>("subscriptions" as GeneratedItemExpand);

type SpaceResponseSchema = PlakyOpenApiComponents["schemas"]["SpaceResponse"];
expectAssignable<SpaceResponseSchema>({});
type ListSpacesOperation = PlakyOpenApiOperations["listSpaces"];
expectAssignable<ListSpacesOperation["parameters"]["query"]>({ expand: ["board"] });

const itemGroupId = ItemGroupId(11);
const itemFileId = ItemFileId("12");
const folderId = FolderId(13);
expectType<ItemGroupIdType>(itemGroupId);
expectType<ItemFileIdType>(itemFileId);
expectType<FolderIdType>(folderId);

const folder = {} as FolderShape;
expectType<FolderIdType | undefined>(folder.id);
expectType<string | undefined>(folder.ranking);
expectType<string | undefined>(folder.title);

const teamShort = {} as TeamShortShape;
expectType<boolean | undefined>(teamShort.allUsersTeam);
expectType<string | undefined>(teamShort.title);

const itemGroup = {} as ItemGroupShape;
expectType<ItemGroupIdType | undefined>(itemGroup.id);
expectType<string | undefined>(itemGroup.color);
expectType<string | undefined>(itemGroup.ranking);
expectType<string | undefined>(itemGroup.title);

const itemFile = {} as ItemFileShape;
expectType<ItemFileIdType | undefined>(itemFile.id);
expectType<string | undefined>(itemFile.createdAt);
expectType<string | null | undefined>(itemFile.description);
expectAssignable<NonNullable<PlakyOpenApiComponents["schemas"]["ItemFieldResponse"]["type"]>>("DEPENDENCY");
expectNotAssignable<NonNullable<PlakyOpenApiComponents["schemas"]["UserResponse"]["status"]>>("SUSPENDED");
expectAssignable<PlakyOpenApiComponents["schemas"]["CommentResponse"]>({ updatedAt: null });
expectAssignable<PlakyOpenApiComponents["schemas"]["ItemFileResponse"]>({ description: null });
expectType<string | undefined>(itemFile.extension);
expectType<string | undefined>(itemFile.fileType);
expectType<string | undefined>(itemFile.name);
expectType<ExactId | undefined>(itemFile.size);
expectType<ExactId | undefined>(itemFile.uploadedBy);

const itemFileDownload = {} as ItemFileDownloadShape;
expectType<string | undefined>(itemFileDownload.url);
expectType<ExactId | undefined>(itemFileDownload.expiresInSeconds);

const boardShape = {} as BoardShape;
expectType<boolean | null | undefined>(boardShape.defaultBoard);
expectAssignable<ResourceRequestOverrides>({ readOnly: true, onBeforeDispatch() {} });
expectType<FolderShape | ExactId | null | undefined>(boardShape.folder);
expectType<SpaceIdType | SpaceShape | undefined>(boardShape.space);

const teamShape = {} as TeamShape;
expectType<ExactId[] | undefined>(teamShape.members);

const itemShape = {} as ItemShape;
expectType<(TeamShortShape | ExactId)[] | null | undefined>(itemShape.subscribedTeams);

const groupListParams = { spaceId: 1, boardId: 2, pageSize: 50 } satisfies ItemGroupListParams;
const groupIteratorParams = { ...groupListParams, limit: 10 } satisfies ItemGroupIteratorParams;
const groupGetParams = { spaceId: 1, boardId: 2, itemGroupId } satisfies ItemGroupGetParams;
const groupCreateBody = { title: "Backlog", color: "#123456" } satisfies ItemGroupCreateBody;
const groupUpdateBody = { title: "Doing", ranking: "m", color: "#654321" } satisfies ItemGroupUpdateBody;
const groupCreateParams = { spaceId: 1, boardId: 2, body: groupCreateBody } satisfies ItemGroupCreateParams;
const groupUpdateParams = { ...groupGetParams, body: groupUpdateBody } satisfies ItemGroupUpdateParams;
const groupDeleteParams = { ...groupGetParams, idempotencyKey: "key" } satisfies ItemGroupDeleteParams;
expectType<Promise<ItemGroupShape>>(client.itemGroups.get(groupGetParams));
expectType<Promise<ItemGroupShape>>(client.itemGroups.create(groupCreateParams));
expectType<Promise<ItemGroupShape>>(client.itemGroups.update(groupUpdateParams));
expectType<Promise<void>>(client.itemGroups.delete(groupDeleteParams));
expectType<Promise<void>>(client.itemGroups.archive(groupDeleteParams));
expectType<Promise<ItemGroupShape[]>>(client.itemGroups.listAll(groupIteratorParams));

const fileListParams = { spaceId: 1, boardId: 2, itemId: 3 } satisfies ItemFileListParams;
const fileGetParams = { ...fileListParams, itemFileId } satisfies ItemFileGetParams;
const fileUploadParams = { ...fileListParams, file: new Blob(["x"]), fileName: "x.txt", contentType: "text/plain" } satisfies ItemFileUploadParams;
const fileUpdateBody = { name: "renamed.txt", description: "Current" } satisfies ItemFileUpdateBody;
const fileUpdateParams = { ...fileGetParams, body: fileUpdateBody } satisfies ItemFileUpdateParams;
const fileDeleteParams = { ...fileGetParams, idempotencyKey: "key" } satisfies ItemFileDeleteParams;
expectType<Promise<ItemFileShape[]>>(client.itemFiles.list(fileListParams));
expectType<Promise<ItemFileShape>>(client.itemFiles.upload(fileUploadParams));
expectType<Promise<ItemFileShape>>(client.itemFiles.get(fileGetParams));
expectType<Promise<ItemFileDownloadShape>>(client.itemFiles.getDownload(fileGetParams));
expectType<Promise<ItemFileShape>>(client.itemFiles.update(fileUpdateParams));
expectType<Promise<void>>(client.itemFiles.delete(fileDeleteParams));

const returnedGroup = await client.itemGroups.get(groupGetParams);
if (returnedGroup.id !== undefined) {
  expectType<Promise<ItemGroupShape>>(client.itemGroups.get({ ...groupListParams, itemGroupId: returnedGroup.id }));
}
const returnedFile = await client.itemFiles.get(fileGetParams);
if (returnedFile.id !== undefined) {
  expectType<Promise<ItemFileShape>>(client.itemFiles.get({ ...fileListParams, itemFileId: returnedFile.id }));
}

const scope = { spaceId: 1, boardId: "2", itemId: 3 };
const exact = "9223372036854775807";
const move = { ...scope, body: { itemGroupId: exact } };
const override = { ...scope, body: { userIds: [1, exact], teamIds: [] } };
const create = { ...scope, body: { parentId: exact, groupId: "0", subscribedUserIds: [exact], subscribedTeamIds: [] } };
const patch = { ...scope, body: { fields: { custom: { nested: true } } } };
declare const dynamic: boolean;
expectType<Promise<ItemSubscriptionShape>>(client.items.getSubscriptions(scope));
expectType<Promise<ItemShape>>(client.items.moveToGroup(move, resourceOverrides));
expectType<Promise<ItemShape>>(client.items.moveToGroup({ ...move, dryRun: false }));
expectType<Promise<DryRunPlan>>(client.items.moveToGroup({ ...move, dryRun: true }));
expectType<Promise<DryRunPlan | ItemShape>>(client.items.moveToGroup({ ...move, dryRun: dynamic }));
expectType<Promise<void>>(client.items.overrideSubscriptions(override, resourceOverrides));
expectType<Promise<void>>(client.items.overrideSubscriptions({ ...override, dryRun: false }));
expectType<Promise<DryRunPlan>>(client.items.overrideSubscriptions({ ...override, dryRun: true }));
expectType<Promise<DryRunPlan | void>>(client.items.overrideSubscriptions({ ...override, dryRun: dynamic }));
expectType<Promise<ItemShape>>(client.items.create(create));
expectType<Promise<ItemShape>>(client.items.create({ ...create, dryRun: false }));
expectType<Promise<DryRunPlan>>(client.items.create({ ...create, dryRun: true }));
expectType<Promise<DryRunPlan | ItemShape>>(client.items.create({ ...create, dryRun: dynamic }));
expectType<Promise<ItemShape>>(client.items.updateFields(patch));
expectType<Promise<ItemShape>>(client.items.updateFields({ ...patch, dryRun: false }));
expectType<Promise<DryRunPlan>>(client.items.updateFields({ ...patch, dryRun: true }));
expectType<Promise<DryRunPlan | ItemShape>>(client.items.updateFields({ ...patch, dryRun: dynamic }));
expectError(client.items.overrideSubscriptions({ ...scope, body: { userIds: [], teamIds: "1" } }));
expectError(client.items.overrideSubscriptions({ ...scope, body: {} }));
expectError(client.items.overrideSubscriptions({ ...scope, body: { userIds: [] } }));
expectError(client.items.overrideSubscriptions({ ...scope, body: { teamIds: [] } }));
expectError(client.items.overrideSubscriptions({ ...scope, body: { userIds: undefined, teamIds: [] } }));
expectType<Promise<void>>(client.items.overrideSubscriptions({ ...scope, body: { userIds: [], teamIds: [] } }));
expectError(client.items.updateField({ ...scope, itemFieldKey: "status-1", body: {} }));
expectType<Promise<ItemShape>>(client.items.updateField({ ...scope, itemFieldKey: "status-1", body: { value: null } }));
expectType<Promise<ItemShape>>(client.items.updateField({ ...scope, itemFieldKey: "status-1", body: { value: undefined } }));
expectError(client.items.moveToGroup({ ...scope, body: {} }));
expectType<Promise<StrictPagedResult<ItemShape>>>(client.items.list({ ...scope, parentId: exact, boardViewId: exact }));
expectType<Promise<CommentShape>>(client.comments.create({ ...scope, body: { text: "hello", repliesToId: exact } }));
expectType<Promise<BoardShape[]>>(client.boards.listAll({ spaceId: exact }));
expectAssignable<AsyncIterable<BoardShape>>(client.boards.iterate({ spaceId: 1 }));
expectType<ExactId | undefined>(({} as ReactionUser).createdById);
expectType<Promise<ItemFileDownloadShape>>(client.itemFiles.getDownloadLink(fileGetParams));

expectType<string>(dateField("2024-02-29T00:00:00Z"));
expectType<string>(dateField(new Date()));
expectType<FieldDescription[]>(describeFields({} as BoardShape));
expectType<readonly FieldOption[] | undefined>(({} as FieldDescription).options);
expectType<string>(richTextField("<p>abc</p>"));
expectType<{ url: string; displayText: string }>(linkField({ url: "https://example.test", text: "label" }));
expectType<{ url: string; displayText: string }>(linkField({ url: "https://example.test", displayText: "label" }));
expectType<PersonFieldOutput>(personField({ users: [exact, { email: "a@b" }], teams: [1, { id: exact }] }));
expectType<{ start: string; end: string }>(timelineField({ start: "2024-02-29T00:00:00Z", end: new Date() }));
expectError(timelineField({ start: "2024-02-29T00:00:00Z" }));
expectError(personField({ teams: [{ id: false }] }));
expectAssignable<FieldShape>({ type: "DEPENDENCY", configuration: { mode: "NONE", linkedAttributeKey: "date-1" } });
expectAssignable<DependencyConfiguration>({ mode: "FUTURE_MODE" });
expectNotAssignable<FieldShape>({ type: "DEPENDENCY", configuration: { mode: 1 } } as const);
for (const field of boardShape.fields ?? []) {
  if (field.type === "DEPENDENCY") {
    expectAssignable<DependencyConfiguration | undefined>(field.configuration);
    expectType<"NONE" | "FLEXIBLE" | "STRICT" | (string & {}) | undefined>(field.configuration?.mode);
    expectType<string | undefined>(field.configuration?.linkedAttributeKey);
    expectType<unknown>(field.value);
  }
}

expectType<{ status: string }>(redactRecord({ status: "completed" }));
expectType<{ status: string }>(redactRecord({ status: "completed" }, { keepNames: new Set(["status"]), keepValues: new Set(["completed"]) }));
expectType<{ status: string }>(redactRecord({ status: "completed" }, { keepValues: new Set<string>() }));
expectError(redactRecord({ status: "completed" }, { keepNames: ["status"] }));
expectError(redactRecord({ status: "completed" }, { keep: new Set(["status"]) }));
