export { PlakyClient, DEFAULT_SERVER_URL } from "./client/client.js";
export type { PlakyClientOptions } from "./client/client.js";

export { SpacesResource } from "./client/spaces.js";
export type { SpaceExpand, SpaceGetParams, SpaceIteratorParams, SpaceListParams } from "./client/spaces.js";
export { BoardsResource } from "./client/boards.js";
export { ItemsResource } from "./client/items.js";
export type {
  ItemMoveToGroupParams,
  ItemSubscriptionsParams,
  ItemOverrideSubscriptionsParams,
  ItemExpand,
  ItemGetParams,
  ItemIteratorParams,
  ItemListParams,
  ItemListSubitemsParams,
  ItemCreateParams,
  ItemCreateBody,
  ItemFieldValueBody,
  ItemUpdateFieldParams,
  ItemUpdateFieldsParams,
  ItemDeleteParams,
  SubitemsBehaviour,
} from "./client/items.js";
export { ItemCommentsResource } from "./client/item-comments.js";
export type { CommentScopeParams, CommentWriteBody } from "./client/item-comments.js";
export { ReactionsResource } from "./client/reactions.js";
export type { ReplaceReactionsParams, ReactionReplaceBody, ReactionReplaceResult, ReactionUser } from "./client/reactions.js";
export { UsersResource } from "./client/users.js";
export type { UserIteratorParams, UserListParams, UserStatus, UserType } from "./client/users.js";
export { TeamsResource } from "./client/teams.js";
export { ItemGroupsResource } from "./client/item-groups.js";
export type {
  ItemGroupCreateBody,
  ItemGroupUpdateBody,
  ItemGroupListParams,
  ItemGroupIteratorParams,
  ItemGroupGetParams,
  ItemGroupCreateParams,
  ItemGroupUpdateParams,
  ItemGroupDeleteParams,
} from "./client/item-groups.js";
export { ItemFilesResource } from "./client/item-files.js";
export type {
  ItemFileUpdateBody,
  ItemFileListParams,
  ItemFileGetParams,
  ItemFileUploadParams,
  ItemFileUpdateParams,
  ItemFileDeleteParams,
} from "./client/item-files.js";

export {
  PlakyError,
  PlakyConnectionError,
  PlakyTimeoutError,
  PlakyAbortError,
  PlakyDecodeError,
  PlakyUnexpectedStatusError,
  PlakyReadOnlyError,
  PlakyResponseContractError,
  PlakyResponseTooLargeError,
  PlakyApiError,
  PlakyAuthError,
  PlakyPermissionError,
  PlakyNotFoundError,
  PlakyConflictError,
  PlakyValidationError,
  PlakyUnprocessableEntityError,
  PlakyRateLimitError,
  PlakyServerError,
  PlakyAmbiguousMatchError,
} from "./runtime/errors.js";
export type { NormalizedProblem, NormalizedProblemFamily, PlakyProblem } from "./runtime/errors.js";
export { PlakyPartialMutationError } from "./runtime/mutations.js";
export type {
  MutationErrorSummary,
  MutationPhase,
  MutationReceipt,
  MutationReceiptStatus,
} from "./runtime/mutations.js";
export type {
  ApiKeyProvider,
  FetchLike,
  HeaderProvider,
  PlakyApiResponse,
  PlakyRequestOverrides,
  ResourceRequestOverrides,
  QueryParams,
  ResponseType,
} from "./runtime/types.js";

export { newIdempotencyKey } from "./runtime/idempotency.js";
export { redact, redactRecord } from "./runtime/redact.js";
export { withRetries } from "./runtime/retries.js";
export type { RetryOptions } from "./runtime/retries.js";
export type { Interceptors, RequestInterceptorContext, ResponseInterceptorContext } from "./runtime/interceptors.js";
export { RateLimitSink } from "./runtime/rate-limit.js";
export type { RateLimitSnapshot } from "./runtime/rate-limit.js";
export { paginate } from "./runtime/pagination.js";
export type { Page, PageFetcher, PageOptions, PaginatedIterator } from "./runtime/pagination.js";
export {
  DEFAULT_CHUNK_MAX_BYTES,
  DEFAULT_CHUNK_MAX_ITEMS,
  MAX_MATERIALIZED_BYTES,
  MAX_MATERIALIZED_ITEMS,
  PlakyMaterializationLimitError,
  PlakyOutputLimitError,
  iteratePagedChunks,
  readPagedChunk,
  utf8ByteLength,
} from "./runtime/chunks.js";
export type { BoundedChunk, ChunkIterator, ChunkOptions, PageCursor } from "./runtime/chunks.js";
export type { PlakyRequestOptions } from "./runtime/http.js";
export {
  MAX_UPLOAD_BYTES_HARD_CEILING,
  MAX_UPLOAD_FILENAME_BYTES,
  UploadValidationError,
  decodeBase64Upload,
  estimateBase64DecodedBytes,
  normalizeUpload,
  normalizeUploadMediaType,
  normalizeUploadMetadata,
  validateBlobUpload,
  validateUploadFileName,
  validateUploadLimit,
} from "./runtime/upload.js";
export type {
  NormalizedUpload,
  UploadInput,
  UploadMetadata,
  UploadValidationCode,
} from "./runtime/upload.js";

export type {
  paths as PlakyOpenApiPaths,
  components as PlakyOpenApiComponents,
  operations as PlakyOpenApiOperations,
} from "./generated/types.js";

export {
  SpaceId,
  BoardId,
  ItemId,
  CommentId,
  FieldKey,
  UserId,
  TeamId,
  ItemGroupId,
  ItemFileId,
  FolderId,
  asSpaceId,
  asBoardId,
  asItemId,
  asCommentId,
  asFieldKey,
  asUserId,
  asTeamId,
  asItemGroupId,
  asItemFileId,
  asFolderId,
} from "./runtime/ids.js";
export type {
  SpaceId as SpaceIdType,
  BoardId as BoardIdType,
  ItemId as ItemIdType,
  CommentId as CommentIdType,
  FieldKey as FieldKeyType,
  UserId as UserIdType,
  TeamId as TeamIdType,
  ItemGroupId as ItemGroupIdType,
  ItemFileId as ItemFileIdType,
  FolderId as FolderIdType,
  Branded,
} from "./runtime/ids.js";

export type {
  PagedResult,
  StrictPagedResult,
  FieldShape,
  ExactId,
  ItemSubscriptionShape,
  DependencyConfiguration,
  ItemFieldShape,
  ItemGroupShape,
  FolderShape,
  TeamShortShape,
  ItemFileShape,
  ItemFileDownloadShape,
  BoardKind,
  BoardShape,
  SpaceKind,
  SpaceShape,
  ShortUserShape,
  UserShape,
  TeamShape,
  ReactionShape,
  ReactionDetailShape,
  CommentShape,
  ItemShape,
} from "./client/shapes.js";
export { fieldLabel } from "./client/shapes.js";

export type { DryRunPlan } from "./client/items.js";

export { describeFields } from "./fields/describe.js";
export type { FieldDescription, FieldOption } from "./fields/describe.js";
export { fieldValues, omitUndefined } from "./fields/values.js";
export type { FieldValues } from "./fields/values.js";
export {
  stringField,
  dateField,
  richTextField,
  statusField,
  tagField,
  personField,
  timelineField,
  linkField,
  numberField,
} from "./fields/builders.js";
export type {
  PersonRef,
  TeamRef,
  PersonFieldInput,
  PersonFieldOutput,
  TimelineFieldInput,
  LinkFieldInput,
} from "./fields/builders.js";

export {
  resolveSpace,
  resolveBoard,
  resolveSpaceAndBoard,
  resolveUser,
  resolveTeam,
  resolveItem,
  resolveItemsInBoard,
  resolveItemGroupInBoard,
  resolveItemFileOnItem,
} from "./resolvers/index.js";
export type { EntityRef, EntitySelector } from "./resolvers/index.js";

export { PlakyCsvSchemaChangeError } from "./workflows/internal/csv.js";
export {
  workspaceMap,
  searchItems,
  searchItemsDetailed,
  bulkUpdateItems,
  exportItems,
  readItemChunk,
  iterateItemChunks,
  readItemExportChunk,
  iterateItemExportChunks,
} from "./workflows/index.js";
export type {
  SearchItemsParams,
  SearchItemsDetailedResult,
  BulkUpdateParams,
  ExportItemsParams,
  ItemExportChunkParams,
  ItemExportCsvSchema,
  WorkspaceMapOptions,
  ItemChunkParams,
  ItemExportChunk,
} from "./workflows/index.js";
export {
  normalizeBase64UploadPlan,
  normalizeBlobUploadPlan,
  normalizeCommentPlan,
  normalizeItemCreatePlan,
  normalizeMoveToGroupPlan,
  normalizeOverrideSubscriptionsPlan,
  normalizeItemFileUpdatePlan,
  normalizeItemGroupCreatePlan,
  normalizeItemGroupUpdatePlan,
  normalizeItemUpdateFieldsPlan,
} from "./workflows/mutation-plans.js";
export type { NormalizedMutationPlan, NormalizedUploadPlan } from "./workflows/mutation-plans.js";
