import { requestObject, type PlakyClient } from "./client.js";
import { assertPagedResult, paginate, type PaginatedIterator } from "../runtime/pagination.js";
import type { ResourceRequestOverrides } from "../runtime/types.js";
import type { StrictPagedResult, UserShape } from "./shapes.js";

const statuses = ["ACTIVE", "PENDING", "INACTIVE"] as const;
const types = ["OWNER", "ADMIN", "MEMBER", "VIEWER"] as const;
export type UserStatus = typeof statuses[number];
export type UserType = typeof types[number];

export type UserListParams = {
  emails?: readonly string[] | undefined;
  status?: UserStatus | undefined;
  type?: UserType | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
};

export type UserIteratorParams = Omit<UserListParams, "page"> & {
  limit?: number | undefined;
};

export class UsersResource {
  constructor(private readonly client: PlakyClient) {}

  async list(query?: UserListParams, options?: ResourceRequestOverrides): Promise<StrictPagedResult<UserShape>> {
    if (query?.status !== undefined && !statuses.includes(query.status)) throw new RangeError("Invalid user status");
    if (query?.type !== undefined && !types.includes(query.type)) throw new RangeError("Invalid user type");
    if (query?.emails !== undefined && new Set(query.emails).size !== query.emails.length) throw new RangeError("Duplicate user emails");
    const response = await this.client.request<unknown>(
      {
        method: "GET",
        path: "/v1/public/users",
        query,
        queryArrayFormat: { emails: "repeat" },
        operationId: "listUsers",
        expectedStatuses: [200],
      },
      options,
    );
    return assertPagedResult<UserShape>(response, "listUsers");
  }

  async me(options?: ResourceRequestOverrides): Promise<UserShape> {
    return requestObject<UserShape>(
      this.client,
      {
        method: "GET",
        path: "/v1/public/users/me",
        operationId: "getCurrentUser",
        expectedStatuses: [200],
      },
      options,
    );
  }

  iterate(opts: UserIteratorParams = {}, options?: ResourceRequestOverrides): PaginatedIterator<UserShape> {
    const { limit, pageSize, ...query } = opts;
    return paginate<UserShape>(
      async ({ page, pageSize }) => {
        const res = await this.list({ ...query, page, pageSize }, options);
        return { data: res.data, hasMore: res.hasMore, raw: res };
      },
      { pageSize, limit },
    );
  }

  async listAll(opts: UserIteratorParams = {}, options?: ResourceRequestOverrides): Promise<UserShape[]> {
    const out: UserShape[] = [];
    for await (const u of this.iterate(opts, options)) out.push(u);
    return out;
  }
}
