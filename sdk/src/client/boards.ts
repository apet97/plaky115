import { requestObject, type PlakyClient } from "./client.js";
import { idPathSegment } from "./path.js";
import { assertPagedResult, paginate, type PaginatedIterator } from "../runtime/pagination.js";
import type { ResourceRequestOverrides } from "../runtime/types.js";
import type { SpaceId, BoardId } from "../runtime/ids.js";
import type { StrictPagedResult, BoardShape } from "./shapes.js";

export class BoardsResource {
  constructor(private readonly client: PlakyClient) {}

  async list(params: { spaceId: SpaceId | string | number; page?: number | undefined; pageSize?: number | undefined }, options?: ResourceRequestOverrides): Promise<StrictPagedResult<BoardShape>> {
    const { spaceId, ...query } = params;
    const response = await this.client.request<unknown>(
      {
        method: "GET",
        path: `/v1/public/spaces/${idPathSegment(spaceId)}/boards`,
        query,
        operationId: "listBoards",
        expectedStatuses: [200],
      },
      options,
    );
    return assertPagedResult<BoardShape>(response, "listBoards");
  }

  async get(params: { spaceId: SpaceId | string | number; boardId: BoardId | string | number }, options?: ResourceRequestOverrides): Promise<BoardShape> {
    return requestObject<BoardShape>(
      this.client,
      {
        method: "GET",
        path: `/v1/public/spaces/${idPathSegment(params.spaceId)}/boards/${idPathSegment(params.boardId)}`,
        operationId: "getBoard",
        expectedStatuses: [200],
      },
      options,
    );
  }

  iterate(params: { spaceId: SpaceId | string | number; pageSize?: number | undefined; limit?: number | undefined }, options?: ResourceRequestOverrides): PaginatedIterator<BoardShape> {
    return paginate<BoardShape>(
      async ({ page, pageSize }) => {
        const res = await this.list({ spaceId: params.spaceId, page, pageSize }, options);
        return { data: res.data, hasMore: res.hasMore, raw: res };
      },
      { pageSize: params.pageSize, limit: params.limit },
    );
  }

  async listAll(params: { spaceId: SpaceId | string | number; pageSize?: number | undefined; limit?: number | undefined }, options?: ResourceRequestOverrides): Promise<BoardShape[]> {
    const out: BoardShape[] = [];
    for await (const b of this.iterate(params, options)) out.push(b);
    return out;
  }
}
