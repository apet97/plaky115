import type { ExactId } from "./shapes.js";
import { requestObject, type PlakyClient } from "./client.js";
import { idPathSegment } from "./path.js";
import { assertArrayResult, paginate, type PaginatedIterator } from "../runtime/pagination.js";
import { resolveExplicitIdempotencyKey } from "../runtime/idempotency.js";
import type { ResourceRequestOverrides } from "../runtime/types.js";
import type { SpaceId, BoardId, ItemId, CommentId } from "../runtime/ids.js";
import type { StrictPagedResult, CommentShape } from "./shapes.js";
import type { components } from "../generated/types.js";
import { normalizeCommentPlan } from "../workflows/mutation-plans.js";

export type CommentScopeParams = {
  spaceId: SpaceId | string | number;
  boardId: BoardId | string | number;
  itemId: ItemId | string | number;
};

export type CommentWriteBody = Omit<components["schemas"]["CommentRequest"], "repliesToId"> & { readonly repliesToId?: ExactId | undefined };

export class ItemCommentsResource {
  constructor(private readonly client: PlakyClient) {}

  async list(params: CommentScopeParams, options?: ResourceRequestOverrides): Promise<StrictPagedResult<CommentShape>> {
    const { spaceId, boardId, itemId } = params;
    const res = await this.client.request<unknown>(
      {
        method: "GET",
        path: `/v1/public/spaces/${idPathSegment(spaceId)}/boards/${idPathSegment(boardId)}/items/${idPathSegment(itemId)}/comments`,
        operationId: "listItemComments",
        expectedStatuses: [200],
      },
      options,
    );
    return { data: assertArrayResult<CommentShape>(res, "listItemComments"), hasMore: false };
  }

  async create(params: CommentScopeParams & { body: CommentWriteBody; idempotencyKey?: string | undefined }, options?: ResourceRequestOverrides): Promise<CommentShape> {
    const normalized = normalizeCommentPlan(params);
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    return requestObject<CommentShape>(
      this.client,
      {
        method: "POST",
        path: `/v1/public/spaces/${idPathSegment(params.spaceId)}/boards/${idPathSegment(params.boardId)}/items/${idPathSegment(params.itemId)}/comments`,
        body: normalized.body,
        operationId: "createItemComment",
        requireCreatedId: true,
        expectedStatuses: [200],
      },
      { ...options, idempotencyKey },
    );
  }

  async update(
    params: CommentScopeParams & { itemCommentId: CommentId | string | number; body: CommentWriteBody; idempotencyKey?: string | undefined },
    options?: ResourceRequestOverrides,
  ): Promise<CommentShape> {
    const normalized = normalizeCommentPlan({ ...params, operationId: "updateItemComment" });
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    return requestObject<CommentShape>(
      this.client,
      {
        method: "PUT",
        path: `/v1/public/spaces/${idPathSegment(params.spaceId)}/boards/${idPathSegment(params.boardId)}/items/${idPathSegment(params.itemId)}/comments/${idPathSegment(params.itemCommentId)}`,
        body: normalized.body,
        operationId: "updateItemComment",
        expectedStatuses: [200],
      },
      { ...options, idempotencyKey },
    );
  }

  async delete(params: CommentScopeParams & { itemCommentId: CommentId | string | number; idempotencyKey?: string | undefined }, options?: ResourceRequestOverrides): Promise<void> {
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    await this.client.request<void>(
      {
        method: "DELETE",
        path: `/v1/public/spaces/${idPathSegment(params.spaceId)}/boards/${idPathSegment(params.boardId)}/items/${idPathSegment(params.itemId)}/comments/${idPathSegment(params.itemCommentId)}`,
        operationId: "deleteItemComment",
        expectedStatuses: [200],
        responseType: "void",
      },
      { ...options, idempotencyKey },
    );
  }

  iterate(params: CommentScopeParams & { limit?: number | undefined }, options?: ResourceRequestOverrides): PaginatedIterator<CommentShape> {
    return paginate<CommentShape>(
      async () => {
        const res = await this.list(params, options);
        return { data: res.data, hasMore: res.hasMore, raw: res };
      },
      { limit: params.limit },
    );
  }

  async listAll(params: CommentScopeParams & { limit?: number | undefined }, options?: ResourceRequestOverrides): Promise<CommentShape[]> {
    const out: CommentShape[] = [];
    for await (const c of this.iterate(params, options)) out.push(c);
    return out;
  }
}
