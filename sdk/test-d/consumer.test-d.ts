// Consumer-style checks: everything here must compile without `as`, `!` or a
// manual guard, under the `strict` + `exactOptionalPropertyTypes` settings this
// package is built and type-tested with.
import { expectAssignable, expectError, expectType } from "tsd";
import {
  PlakyClient,
  RateLimitSink,
  bulkUpdateItems,
  normalizeCommentPlan,
  resolveSpaceAndBoard,
  searchItemsDetailed,
  withRetries,
  type BoardShape,
  type CommentShape,
  type ExactId,
  type FieldShape,
  type FolderShape,
  type ItemFieldShape,
  type ItemFileDownloadShape,
  type ItemFileShape,
  type ItemGroupShape,
  type ItemShape,
  type ItemSubscriptionShape,
  type PlakyOpenApiComponents,
  type ReactionDetailShape,
  type ReactionReplaceResult,
  type ReactionShape,
  type ReactionUser,
  type ShortUserShape,
  type SpaceShape,
  type TeamShape,
  type TeamShortShape,
  type UserShape,
  type UserStatus,
  type UserType,
} from "plaky115";

declare const client: PlakyClient;
type Schemas = PlakyOpenApiComponents["schemas"];

// Response shapes against the accepted contract. `Drift` names every contract
// property a hand-written shape omits, types non-nullable although the contract
// allows `null`, or widens to `unknown`.
type Keys<T> = T extends unknown ? keyof T : never;
type Prop<T, K extends PropertyKey> = T extends unknown ? (K extends keyof T ? T[K] : never) : never;
type Drift<Contract, Shape> = Exclude<Keys<Contract>, Keys<Shape>> | {
  [K in Keys<Contract> & Keys<Shape>]: unknown extends Prop<Contract, K> ? never
    : unknown extends Prop<Shape, K> ? K
    : null extends Prop<Contract, K> ? (null extends Prop<Shape, K> ? never : K) : never;
}[Keys<Contract> & Keys<Shape>];

expectType<never>({} as Drift<Schemas["SpaceResponse"], SpaceShape>);
expectType<never>({} as Drift<Schemas["BoardResponse"], BoardShape>);
expectType<never>({} as Drift<Schemas["BoardDefaultValues"], NonNullable<BoardShape["defaultValues"]>>);
expectType<never>({} as Drift<Schemas["ItemAttributeDefinition"], NonNullable<BoardShape["fields"]>[number]>);
expectType<never>({} as Drift<Schemas["ItemResponse"], ItemShape>);
expectType<never>({} as Drift<Schemas["ItemFieldResponse"], ItemFieldShape>);
expectType<never>({} as Drift<Schemas["ItemGroupResponse"], ItemGroupShape>);
expectType<never>({} as Drift<Schemas["ItemFileResponse"], ItemFileShape>);
expectType<never>({} as Drift<Schemas["ItemFileDownloadResponse"], ItemFileDownloadShape>);
expectType<never>({} as Drift<Schemas["ItemSubscriptionResponse"], ItemSubscriptionShape>);
expectType<never>({} as Drift<Schemas["CommentResponse"], CommentShape>);
expectType<never>({} as Drift<Schemas["ReactionResponse"], ReactionShape>);
expectType<never>({} as Drift<Schemas["ReactionDetails"], ReactionDetailShape>);
expectType<never>({} as Drift<Schemas["ReactionPutResponse"], ReactionReplaceResult>);
expectType<never>({} as Drift<Schemas["ReactionResponseNoCode"], ReactionUser>);
expectType<never>({} as Drift<Schemas["UserResponse"], UserShape>);
expectType<never>({} as Drift<Schemas["UserDetails"], NonNullable<UserShape["details"]>>);
expectType<never>({} as Drift<Schemas["ShortUserResponse"], ShortUserShape>);
expectType<never>({} as Drift<Schemas["TeamResponse"], TeamShape>);
expectType<never>({} as Drift<Schemas["TeamShortResponse"], TeamShortShape>);
expectType<never>({} as Drift<Schemas["FolderResponse"], FolderShape>);

// Board field definitions narrow to the configuration of their attribute type.
const board = await client.boards.get({ spaceId: 1, boardId: 2 });
expectType<ExactId | undefined>(board.defaultValues?.groupId);
for (const field of board.fields ?? []) {
  if (field.type === "STATUS") {
    expectAssignable<readonly Schemas["StatusLabelDefinition"][] | undefined>(field.configuration?.values);
    expectType<boolean | undefined>(field.configuration?.values?.[0]?.isFinal);
    expectType<string | undefined>(field.configuration?.defaultValue);
  }
  if (field.type === "TAG") {
    expectAssignable<readonly Schemas["TagLabelDefinition"][] | undefined>(field.configuration?.values);
    expectType<string | undefined>(field.configuration?.values?.[0]?.title);
  }
  if (field.type === "NUMBER") expectType<string | null | undefined>(field.configuration?.customUnitValue);
  if (field.type === "PERSON") expectType<"ONE" | "TWO" | "THREE" | "UNLIMITED" | (string & {}) | undefined>(field.configuration?.limit);
  if (field.type === "DATE_TIME") expectType<boolean | undefined>(field.configuration?.showWeekNumbers);
  if (field.type === "TIMELINE") expectType<boolean | undefined>(field.configuration?.showTime);
}

// A returned user has typed details. Response shapes stay open; request filters stay closed.
const me = await client.users.me();
expectType<string | null | undefined>(me.details?.title);

type BoardField = NonNullable<BoardShape["fields"]>[number];
declare const handBuiltFields: FieldShape[];
expectAssignable<BoardField>({ type: "FORMULA", configuration: { expression: "1 + 1" } });
expectAssignable<BoardField>({ key: "untyped-1" });
expectAssignable<BoardField>({ type: "PERSON", configuration: { limit: "FOUR" } });
expectAssignable<BoardField>({ type: "NUMBER", configuration: { unit: "YEN", alignment: "JUSTIFY", unitAlignment: "TOP" } });
expectAssignable<BoardField>({ type: "DEPENDENCY", configuration: { mode: "LOOSE" } });
expectAssignable<FieldShape>({ type: "DEPENDENCY", configuration: { mode: "LOOSE" } });
expectAssignable<BoardShape>({ fields: handBuiltFields });
expectAssignable<UserShape>({ status: "SUSPENDED", type: "GUEST" });
expectAssignable<ShortUserShape>({ type: "GUEST" });
expectType<UserStatus>({} as Extract<Exclude<UserShape["status"], undefined>, UserStatus>);
expectType<UserType>({} as Extract<Exclude<UserShape["type"], undefined>, UserType>);
expectType<UserType>({} as Extract<Exclude<ShortUserShape["type"], undefined>, UserType>);
expectError(client.users.list({ status: me.status }));
expectError(client.users.list({ type: me.type }));
expectError(client.users.list({ status: "SUSPENDED" }));
expectError(client.users.list({ type: "GUEST" }));
expectError(client.items.list({ spaceId: 1, boardId: 2, expand: ["formula"] }));
expectError(client.items.list({ spaceId: 1, boardId: 2, subitemsBehaviour: "FLATTEN" }));

// Optional inputs accept a value that may be undefined, so wrappers can pass
// their own optional arguments straight through.
declare const count: number | undefined;
declare const text: string | undefined;
declare const flag: boolean | undefined;
declare const id: ExactId | undefined;
declare const ids: ExactId[] | undefined;
declare const signal: AbortSignal | undefined;
declare const statuses: readonly number[] | undefined;
const scope = { spaceId: 1, boardId: 2, itemId: 3 };

await client.boards.list({ spaceId: 1, page: count, pageSize: count });
await client.boards.listAll({ spaceId: 1, pageSize: count, limit: count });
await client.teams.list({ page: count, pageSize: count });
await client.teams.listAll({ pageSize: count, limit: count });
await client.items.list({ spaceId: 1, boardId: 2, page: count, pageSize: count });
await client.comments.listAll({ ...scope, limit: count });
await client.items.create({
  ...scope,
  idempotencyKey: text,
  dryRun: flag,
  body: { title: text, groupTitle: text, groupId: id, parentId: id, subscribedUserIds: ids, subscribedTeamIds: ids, fields: undefined },
});
expectType<Promise<ItemShape>>(client.items.create({ ...scope, body: {}, dryRun: undefined }));
await client.items.updateField({ ...scope, itemFieldKey: "status-1", body: { value: "Done" }, idempotencyKey: text });
await client.items.updateFields({ ...scope, body: {}, idempotencyKey: text, dryRun: flag });
await client.items.moveToGroup({ ...scope, body: { itemGroupId: 4 }, idempotencyKey: text, dryRun: flag });
await client.items.overrideSubscriptions({ ...scope, body: { userIds: ids, teamIds: ids }, idempotencyKey: text, dryRun: flag });
await client.items.delete({ ...scope, idempotencyKey: text });
await client.comments.create({ ...scope, body: { text: "hello", repliesToId: id }, idempotencyKey: text });
await client.comments.update({ ...scope, itemCommentId: 4, body: { text: "hello", repliesToId: id }, idempotencyKey: text });
await client.comments.delete({ ...scope, itemCommentId: 4, idempotencyKey: text });
await client.reactions.replace({ ...scope, itemCommentId: 4, body: { reactions: [{ value: "1f44d" }] }, idempotencyKey: text });
await client.itemGroups.create({ spaceId: 1, boardId: 2, body: { title: "Backlog", color: "#123456", ranking: text } });
await client.itemFiles.update({ ...scope, itemFileId: 5, body: { name: "report.txt", description: text } });
await bulkUpdateItems(client, { space: 1, board: 2, updates: [], dryRun: flag, throwOnError: flag, signal, onProgress: undefined });
await searchItemsDetailed(client, { space: 1, board: 2, query: "", limit: count, signal, onProgress: undefined });
await resolveSpaceAndBoard(client, { space: 1, board: 2, loadBoardFields: flag });
await client.request({ method: "GET", path: "/v1/public/users/me", expectedStatuses: statuses, sensitiveOutput: flag, requireCreatedId: flag });
await withRetries(async () => "ok", { maxRetries: 1, baseDelayMs: count, isRetryable: undefined });
normalizeCommentPlan({ ...scope, itemCommentId: id, operationId: undefined, body: { text: "hello" } });
new PlakyClient({ apiKey: "key", interceptors: { request: undefined, response: undefined } });
new RateLimitSink({ windowMs: count, maxPerWindow: count });
