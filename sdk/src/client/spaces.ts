import { requestObject, type PlakyClient } from "./client.js";
import { idPathSegment } from "./path.js";
import { assertPagedResult, paginate, type PaginatedIterator } from "../runtime/pagination.js";
import type { ResourceRequestOverrides } from "../runtime/types.js";
import type { SpaceId } from "../runtime/ids.js";
import type { StrictPagedResult, SpaceShape } from "./shapes.js";

export type SpaceExpand = "board";

export type SpaceListParams = {
  expand?: readonly SpaceExpand[] | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
};

export type SpaceGetParams = {
  spaceId: SpaceId | string | number;
  expand?: readonly SpaceExpand[] | undefined;
};

export type SpaceIteratorParams = Omit<SpaceListParams, "page"> & {
  limit?: number | undefined;
};

export class SpacesResource {
  constructor(private readonly client: PlakyClient) {}

  async list(query?: SpaceListParams, options?: ResourceRequestOverrides): Promise<StrictPagedResult<SpaceShape>> {
    const response = await this.client.request<unknown>(
      {
        method: "GET",
        path: "/v1/public/spaces",
        query,
        queryArrayFormat: { expand: "comma" },
        operationId: "listSpaces",
        expectedStatuses: [200],
      },
      options,
    );
    return assertPagedResult<SpaceShape>(response, "listSpaces");
  }

  get(spaceId: SpaceId | string | number, options?: ResourceRequestOverrides): Promise<SpaceShape>;
  get(params: SpaceGetParams, options?: ResourceRequestOverrides): Promise<SpaceShape>;
  async get(spaceIdOrParams: SpaceId | string | number | SpaceGetParams, options?: ResourceRequestOverrides): Promise<SpaceShape> {
    const params = isSpaceGetParams(spaceIdOrParams) ? spaceIdOrParams : { spaceId: spaceIdOrParams };
    const { spaceId, ...query } = params;
    return requestObject<SpaceShape>(
      this.client,
      {
        method: "GET",
        path: `/v1/public/spaces/${idPathSegment(spaceId)}`,
        query,
        queryArrayFormat: { expand: "comma" },
        operationId: "getSpace",
        expectedStatuses: [200],
      },
      options,
    );
  }

  iterate(opts: SpaceIteratorParams = {}, options?: ResourceRequestOverrides): PaginatedIterator<SpaceShape> {
    const { limit, pageSize, ...query } = opts;
    return paginate<SpaceShape>(
      async ({ page, pageSize }) => {
        const res = await this.list({ ...query, page, pageSize }, options);
        return { data: res.data, hasMore: res.hasMore, raw: res };
      },
      { pageSize, limit },
    );
  }

  async listAll(opts: SpaceIteratorParams = {}, options?: ResourceRequestOverrides): Promise<SpaceShape[]> {
    const out: SpaceShape[] = [];
    for await (const s of this.iterate(opts, options)) out.push(s);
    return out;
  }
}

function isSpaceGetParams(value: SpaceId | string | number | SpaceGetParams): value is SpaceGetParams {
  return typeof value === "object" && value !== null && "spaceId" in value;
}
