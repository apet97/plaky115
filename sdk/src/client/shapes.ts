import type { components } from "../generated/types.js";
import type {
  SpaceId,
  BoardId,
  ItemId,
  CommentId,
  UserId,
  TeamId,
  ItemGroupId,
  ItemFileId,
  FolderId,
} from "../runtime/ids.js";

export type ExactId = number | string;

type Schemas = components["schemas"];
type WithBrandedId<T, Id> = Omit<T, "id"> & { id?: Id | undefined };

// A request body whose optional properties also accept an explicit `undefined`
// (omitted from the wire), so callers under `exactOptionalPropertyTypes` can
// pass their own optional values straight through.
export type OptionalInput<T> = { [K in keyof T]: {} extends Pick<T, K> ? T[K] | undefined : T[K] };

// A response-position enum: the values the contract lists, which editors still
// complete, plus any other string. The SDK does not validate responses, so a
// value Plaky adds later must type-check instead of being ruled out.
type OpenEnum<T extends string> = T | (string & {});
type OpenEnums<T> = { [K in keyof T]: T[K] | (string extends T[K] ? never : [Extract<T[K], string>] extends [never] ? never : string & {}) };

export type DependencyConfiguration = OpenEnums<Schemas["DependencyConfiguration"]>;

export type PagedResult<T> = {
  data?: T[] | undefined;
  hasMore?: boolean | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
};

export type StrictPagedResult<T> = {
  data: T[];
  hasMore: boolean;
  page?: number | undefined;
  pageSize?: number | undefined;
};

type AttributeDefinition = Schemas["ItemAttributeDefinition"];
type KnownFieldType<T> = T extends { readonly type: infer K extends string } ? string extends K ? never : K : never;
type OtherFieldType = Exclude<KnownFieldType<AttributeDefinition>, "DEPENDENCY">;

type FieldBase = {
  id?: number | string | undefined;
  key?: string | undefined;
  name?: string | undefined;
  description?: string | null | undefined;
  title?: string | undefined;
  value?: unknown;
};

export type FieldShape = FieldBase & (
  | { type: "DEPENDENCY"; configuration?: DependencyConfiguration | undefined }
  | { type: OtherFieldType; configuration?: Record<string, unknown> | undefined }
  | { type?: string | undefined; configuration?: (Record<string, unknown> & DependencyConfiguration) | undefined }
);

type DefinitionVariant<D> = D extends { readonly type: infer K; readonly configuration?: infer C }
  ? { type: K; configuration?: (OpenEnums<C> & Record<string, unknown>) | undefined }
  : never;

type KnownConfiguration<D> = D extends { readonly configuration?: infer C } ? (unknown extends C ? never : OpenEnums<C>) : never;
type Intersection<U> = (U extends unknown ? (member: U) => void : never) extends (member: infer I) => void ? I : never;

// A board field definition. `field.type === "STATUS"` narrows `configuration`
// to the configuration the contract declares for that type. The last variant
// accepts any other `type`, including a hand-built `FieldShape`. TypeScript
// cannot drop it when a known type is tested, so its configuration is the
// intersection of the known ones and leaves their property types as narrowed.
type BoardFieldShape = FieldBase & (
  | DefinitionVariant<AttributeDefinition>
  | { type?: string | undefined; configuration?: (Record<string, unknown> & Intersection<KnownConfiguration<AttributeDefinition>>) | undefined }
);

type BoardDefaultValuesShape = Omit<Schemas["BoardDefaultValues"], "groupId" | "subscribedTeamIds" | "subscribedUserIds"> & {
  readonly groupId?: ExactId;
  readonly subscribedTeamIds?: readonly ExactId[];
  readonly subscribedUserIds?: readonly ExactId[];
};

export type ItemFieldShape = FieldShape & {
  itemId?: ItemId | undefined;
};

export type ItemGroupShape = WithBrandedId<Schemas["ItemGroupResponse"], ItemGroupId>;

export type FolderShape = WithBrandedId<Schemas["FolderResponse"], FolderId>;

export type TeamShortShape = WithBrandedId<Schemas["TeamShortResponse"], TeamId>;

export type ItemFileShape = WithBrandedId<Omit<Schemas["ItemFileResponse"], "size" | "uploadedBy">, ItemFileId> & {
  readonly size?: ExactId;
  readonly uploadedBy?: ExactId;
};

export type ItemFileDownloadShape = { readonly url?: string; readonly expiresInSeconds?: ExactId };

export type ItemSubscriptionShape = { users?: ShortUserShape[]; teams?: TeamShortShape[] };

export type BoardKind = string;

export type BoardShape = {
  id?: BoardId | undefined;
  title?: string | undefined;
  description?: string | null | undefined;
  fields?: BoardFieldShape[] | undefined;
  groups?: ItemGroupShape[] | undefined;
  space?: SpaceId | SpaceShape | undefined;
  spaceId?: SpaceId | undefined;
  kind?: BoardKind | undefined;
  defaultBoard?: boolean | null | undefined;
  defaultValues?: BoardDefaultValuesShape | null | undefined;
  editPermissionsMode?: string | undefined;
  folder?: FolderShape | ExactId | null | undefined;
  ranking?: string | undefined;
  template?: boolean | undefined;
};

export type SpaceKind = string;

export type SpaceShape = {
  id?: SpaceId | undefined;
  title?: string | undefined;
  description?: string | undefined;
  boards?: BoardShape[] | undefined;
  kind?: SpaceKind | undefined;
  defaultSpace?: boolean | undefined;
  iconUrl?: string | null | undefined;
};

export type ShortUserShape = {
  id?: UserId | undefined;
  name?: string | undefined;
  email?: string | undefined;
  type?: OpenEnum<NonNullable<Schemas["ShortUserResponse"]["type"]>> | undefined;
  avatarUrl?: string | null | undefined;
};

export type UserShape = ShortUserShape & {
  photoUrl?: string | null | undefined;
  status?: OpenEnum<NonNullable<Schemas["UserResponse"]["status"]>> | undefined;
  details?: (Schemas["UserDetails"] & Record<string, unknown>) | undefined;
  role?: string | undefined;
  timezone?: string | undefined;
  createdAt?: string | undefined;
};

export type TeamShape = {
  id?: TeamId | undefined;
  title?: string | undefined;
  allUsersTeam?: boolean | undefined;
  iconUrl?: string | null | undefined;
  members?: ExactId[] | undefined;
  name?: string | undefined;
  description?: string | null | undefined;
};

export type ReactionDetailShape = {
  userId?: UserId | ExactId | undefined;
  reactedAt?: string | undefined;
};

export type ReactionShape = {
  reactionCode?: string | undefined;
  reactedUsers?: ReactionDetailShape[] | undefined;
  emoji?: string | undefined;
  count?: number | undefined;
  reactedByCurrentUser?: boolean | undefined;
  users?: ShortUserShape[] | undefined;
};

export type CommentShape = {
  id?: CommentId | undefined;
  content?: string | undefined;
  text?: string | undefined;
  itemId?: ItemId | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | null | undefined;
  createdBy?: UserId | ExactId | undefined;
  deleted?: boolean | undefined;
  pinned?: boolean | undefined;
  reactions?: ReactionShape[] | undefined;
  replies?: CommentShape[] | undefined;
  author?: ShortUserShape | undefined;
};

export type ItemShape = {
  id?: ItemId | undefined;
  title?: string | undefined;
  archived?: boolean | undefined;
  deleted?: boolean | null | undefined;
  deletedAt?: string | null | undefined;
  board?: BoardId | BoardShape | undefined;
  space?: SpaceId | SpaceShape | undefined;
  group?: number | string | ItemGroupShape | undefined;
  parent?: ItemId | ItemShape | null | undefined;
  ranking?: string | undefined;
  fields?: ItemFieldShape[] | undefined;
  commentCount?: number | undefined;
  fileCount?: number | undefined;
  subitems?: ItemShape[] | null | undefined;
  subscribedTeams?: (TeamShortShape | ExactId)[] | null | undefined;
  subscribedUsers?: (ShortUserShape | ExactId)[] | null | undefined;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
  createdBy?: ShortUserShape | UserId | ExactId | undefined;
  boardId?: BoardId | undefined;
  spaceId?: SpaceId | undefined;
  groupId?: number | string | undefined;
  parentItemId?: ItemId | undefined;
};

export function fieldLabel(field: FieldShape | undefined): string | undefined {
  if (!field) return undefined;
  return field.name ?? field.title ?? undefined;
}
