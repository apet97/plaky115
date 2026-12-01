import type { ExactId } from "./shapes.js";
import { requestObject, type PlakyClient } from "./client.js";
import { idPathSegment } from "./path.js";
import { resolveExplicitIdempotencyKey } from "../runtime/idempotency.js";
import type { ResourceRequestOverrides } from "../runtime/types.js";
import type { SpaceId, BoardId, ItemId, CommentId } from "../runtime/ids.js";
import { jsonBody } from "../workflows/mutation-plans.js";
import type { components } from "../generated/types.js";

export type ReactionReplaceBody = components["schemas"]["ReactionPutRequest"];

export type ReactionUser = { readonly createdAt?: string; readonly createdById?: ExactId };
export type ReactionReplaceResult = { readonly reactions?: Readonly<Record<string, readonly ReactionUser[]>> };

export type ReplaceReactionsParams = {
  spaceId: SpaceId | string | number;
  boardId: BoardId | string | number;
  itemId: ItemId | string | number;
  itemCommentId: CommentId | string | number;
  body: ReactionReplaceBody;
  idempotencyKey?: string | undefined;
};

export class ReactionsResource {
  constructor(private readonly client: PlakyClient) {}

  async replace(params: ReplaceReactionsParams, options?: ResourceRequestOverrides): Promise<ReactionReplaceResult> {
    const body = jsonBody(params.body);
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    return requestObject<ReactionReplaceResult>(
      this.client,
      {
        method: "PUT",
        path: `/v1/public/spaces/${idPathSegment(params.spaceId)}/boards/${idPathSegment(params.boardId)}/items/${idPathSegment(params.itemId)}/comments/${idPathSegment(params.itemCommentId)}/reactions`,
        body,
        operationId: "replaceCommentReactions",
        expectedStatuses: [200],
      },
      { ...options, idempotencyKey },
    );
  }
}
