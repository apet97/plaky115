import { requestObject, type PlakyClient } from "./client.js";
import { idPathSegment } from "./path.js";
import { assertPagedResult, paginate, type PaginatedIterator } from "../runtime/pagination.js";
import type { ResourceRequestOverrides } from "../runtime/types.js";
import type { TeamId } from "../runtime/ids.js";
import type { StrictPagedResult, TeamShape } from "./shapes.js";

export class TeamsResource {
  constructor(private readonly client: PlakyClient) {}

  async list(query?: { page?: number | undefined; pageSize?: number | undefined }, options?: ResourceRequestOverrides): Promise<StrictPagedResult<TeamShape>> {
    const response = await this.client.request<unknown>(
      {
        method: "GET",
        path: "/v1/public/teams",
        query,
        operationId: "listTeams",
        expectedStatuses: [200],
      },
      options,
    );
    return assertPagedResult<TeamShape>(response, "listTeams");
  }

  async get(teamId: TeamId | string | number, options?: ResourceRequestOverrides): Promise<TeamShape> {
    return requestObject<TeamShape>(
      this.client,
      {
        method: "GET",
        path: `/v1/public/teams/${idPathSegment(teamId)}`,
        operationId: "getTeam",
        expectedStatuses: [200],
      },
      options,
    );
  }

  iterate(opts: { pageSize?: number | undefined; limit?: number | undefined } = {}, options?: ResourceRequestOverrides): PaginatedIterator<TeamShape> {
    return paginate<TeamShape>(
      async ({ page, pageSize }) => {
        const res = await this.list({ page, pageSize }, options);
        return { data: res.data, hasMore: res.hasMore, raw: res };
      },
      opts,
    );
  }

  async listAll(opts: { pageSize?: number | undefined; limit?: number | undefined } = {}, options?: ResourceRequestOverrides): Promise<TeamShape[]> {
    const out: TeamShape[] = [];
    for await (const t of this.iterate(opts, options)) out.push(t);
    return out;
  }
}
