import { PlakyResponseContractError } from "../runtime/errors.js";
import { requestObject, type PlakyClient } from "./client.js";
import { idPathSegment, pathSegment } from "./path.js";
import { assertPagedResult, paginate, type PaginatedIterator } from "../runtime/pagination.js";
import { resolveExplicitIdempotencyKey } from "../runtime/idempotency.js";
import type { ResourceRequestOverrides } from "../runtime/types.js";
import type { SpaceId, BoardId, ItemId, FieldKey } from "../runtime/ids.js";
import type { StrictPagedResult, ItemShape, ExactId, ItemSubscriptionShape, OptionalInput } from "./shapes.js";
import type { components } from "../generated/types.js";
import { normalizeItemCreatePlan, normalizeItemUpdateFieldsPlan, normalizeMoveToGroupPlan, normalizeOverrideSubscriptionsPlan, snapshotJson } from "../workflows/mutation-plans.js";

export type ItemCreateBody = OptionalInput<Omit<components["schemas"]["ItemCreateRequest"],
  "parentId" | "groupId" | "subscribedUserIds" | "subscribedTeamIds">> & {
  readonly parentId?: ExactId | undefined;
  readonly groupId?: ExactId | undefined;
  readonly subscribedUserIds?: readonly ExactId[] | undefined;
  readonly subscribedTeamIds?: readonly ExactId[] | undefined;
};

export type ItemFieldValueBody = components["schemas"]["FieldValueChangeRequest"];

export type ItemExpand =
  | "space"
  | "board"
  | "group"
  | "createdBy"
  | "parent"
  | "subscriptions"
  | "fields";
export type SubitemsBehaviour = "INCLUDE" | "EXCLUDE" | "EMBED";

export type ItemListParams = {
  spaceId: SpaceId | string | number;
  boardId: BoardId | string | number;
  boardViewId?: ExactId | undefined;
  parentId?: ItemId | string | number | undefined;
  subitemsBehaviour?: SubitemsBehaviour | undefined;
  expand?: readonly ItemExpand[] | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
};

export type ItemGetParams = {
  spaceId: SpaceId | string | number;
  boardId: BoardId | string | number;
  itemId: ItemId | string | number;
  expand?: readonly ItemExpand[] | undefined;
};

export type ItemListSubitemsParams = {
  spaceId: SpaceId | string | number;
  boardId: BoardId | string | number;
  itemId: ItemId | string | number;
  expand?: readonly ItemExpand[] | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
};

export type ItemIteratorParams = Omit<ItemListParams, "page"> & {
  limit?: number | undefined;
};

export type ItemCreateParams = {
  spaceId: SpaceId | string | number;
  boardId: BoardId | string | number;
  body: ItemCreateBody;
  idempotencyKey?: string | undefined;
  dryRun?: boolean | undefined;
};

export type ItemUpdateFieldParams = {
  spaceId: SpaceId | string | number;
  boardId: BoardId | string | number;
  itemId: ItemId | string | number;
  itemFieldKey: FieldKey | string;
  body: ItemFieldValueBody;
  idempotencyKey?: string | undefined;
};

export type ItemUpdateFieldsParams = {
  spaceId: SpaceId | string | number;
  boardId: BoardId | string | number;
  itemId: ItemId | string | number;
  body: Record<string, unknown>;
  idempotencyKey?: string | undefined;
  dryRun?: boolean | undefined;
};

export type ItemDeleteParams = {
  spaceId: SpaceId | string | number;
  boardId: BoardId | string | number;
  itemId: ItemId | string | number;
  idempotencyKey?: string | undefined;
};

export type ItemSubscriptionsParams = Pick<ItemGetParams, "spaceId" | "boardId" | "itemId">;
export type ItemMoveToGroupParams = Omit<ItemUpdateFieldsParams, "body"> & { body: { itemGroupId: ExactId } };
export type ItemOverrideSubscriptionsParams = Omit<ItemUpdateFieldsParams, "body"> & {
  /**
   * The complete desired subscriber set. Both arrays are required, because the
   * API reads an omitted array as empty and removes those subscribers.
   */
  body: { userIds: readonly ExactId[]; teamIds: readonly ExactId[] };
};

export type DryRunPlan = {
  dryRun: true;
  operation: string;
  payload: Record<string, unknown>;
  targetIds?: Readonly<Record<string, string>>;
  writeCount?: number;
  requiresLiveResolution?: boolean;
};

export class ItemsResource {
  constructor(private readonly client: PlakyClient) {}

  async list(params: ItemListParams, options?: ResourceRequestOverrides): Promise<StrictPagedResult<ItemShape>> {
    const { spaceId, boardId, parentId, boardViewId, ...filters } = params;
    const query = {
      ...filters,
      parentId: parentId === undefined ? undefined : idPathSegment(parentId),
      boardViewId: boardViewId === undefined ? undefined : idPathSegment(boardViewId),
    };
    const response = await this.client.request<unknown>(
      {
        method: "GET",
        path: `/v1/public/spaces/${idPathSegment(spaceId)}/boards/${idPathSegment(boardId)}/items`,
        query,
        queryArrayFormat: { expand: "comma" },
        operationId: "listItems",
        expectedStatuses: [200],
      },
      options,
    );
    return assertPagedResult<ItemShape>(response, "listItems");
  }

  async get(params: ItemGetParams, options?: ResourceRequestOverrides): Promise<ItemShape> {
    const { spaceId, boardId, itemId, ...query } = params;
    return requestObject<ItemShape>(
      this.client,
      {
        method: "GET",
        path: `/v1/public/spaces/${idPathSegment(spaceId)}/boards/${idPathSegment(boardId)}/items/${idPathSegment(itemId)}`,
        query,
        queryArrayFormat: { expand: "comma" },
        operationId: "getItem",
        expectedStatuses: [200],
      },
      options,
    );
  }

  async listSubitems(
    params: ItemListSubitemsParams,
    options?: ResourceRequestOverrides,
  ): Promise<StrictPagedResult<ItemShape>> {
    const { spaceId, boardId, itemId, ...query } = params;
    return this.client.request<unknown>(
      {
        method: "GET",
        path: `/v1/public/spaces/${idPathSegment(spaceId)}/boards/${idPathSegment(boardId)}/items/${idPathSegment(itemId)}/sub-items`,
        query,
        queryArrayFormat: { expand: "comma" },
        operationId: "listSubitems",
        expectedStatuses: [200],
      },
      options,
    ).then((response) => assertPagedResult<ItemShape>(response, "listSubitems"));
  }

  create(params: ItemCreateParams & { dryRun: true }, options?: ResourceRequestOverrides): Promise<DryRunPlan>;
  create(params: ItemCreateParams & { dryRun?: false | undefined }, options?: ResourceRequestOverrides): Promise<ItemShape>;
  create(params: ItemCreateParams, options?: ResourceRequestOverrides): Promise<ItemShape | DryRunPlan>;
  async create(params: ItemCreateParams, options?: ResourceRequestOverrides): Promise<ItemShape | DryRunPlan> {
    const normalized = normalizeItemCreatePlan(params);
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    if (params.dryRun === true) {
      return planMutation(normalized);
    }
    return requestObject<ItemShape>(
      this.client,
      {
        method: "POST",
        path: `/v1/public/spaces/${idPathSegment(params.spaceId)}/boards/${idPathSegment(params.boardId)}/items`,
        body: normalized.body,
        operationId: "createItem",
        requireCreatedId: true,
        expectedStatuses: [201],
      },
      { ...options, idempotencyKey },
    );
  }

  moveToGroup(params: ItemMoveToGroupParams & { dryRun: true }, options?: ResourceRequestOverrides): Promise<DryRunPlan>;
  moveToGroup(params: ItemMoveToGroupParams & { dryRun?: false | undefined }, options?: ResourceRequestOverrides): Promise<ItemShape>;
  moveToGroup(params: ItemMoveToGroupParams, options?: ResourceRequestOverrides): Promise<ItemShape | DryRunPlan>;
  async moveToGroup(params: ItemMoveToGroupParams, options?: ResourceRequestOverrides): Promise<ItemShape | DryRunPlan> {
    const plan = normalizeMoveToGroupPlan(params);
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    if (params.dryRun === true) return planMutation(plan);
    return requestObject<ItemShape>(this.client, {
      method: "PATCH",
      path: `${itemPath(params)}/group`,
      operationId: "moveItemToGroup",
      expectedStatuses: [200],
      body: plan.body,
    }, { ...options, idempotencyKey });
  }

  async getSubscriptions(params: ItemSubscriptionsParams, options?: ResourceRequestOverrides): Promise<ItemSubscriptionShape> {
    const result = await requestObject<ItemSubscriptionShape>(this.client, {
      method: "GET",
      path: `${itemPath(params)}/subscriptions`,
      operationId: "getSubscriptions",
      expectedStatuses: [200],
    }, options);
    for (const key of ["users", "teams"] as const) {
      if (!(key in result)) continue;
      const entries = result[key];
      if (!Array.isArray(entries)) throw new PlakyResponseContractError("getSubscriptions", `/${key}`);
      for (const [index, entry] of entries.entries()) {
        if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
          throw new PlakyResponseContractError("getSubscriptions", `/${key}/${index}`);
        }
      }
    }
    return result;
  }

  /**
   * Replaces every user and team subscription of one item.
   *
   * `body.userIds` and `body.teamIds` are both required. The live API reads an
   * omitted array as empty and removes those subscribers (observed 2026-11-29),
   * so a body missing either one is rejected with a `TypeError` before any
   * request, for the dry-run plan as well. Pass an empty array to remove every
   * subscribed user or team deliberately.
   */
  overrideSubscriptions(params: ItemOverrideSubscriptionsParams & { dryRun: true }, options?: ResourceRequestOverrides): Promise<DryRunPlan>;
  overrideSubscriptions(params: ItemOverrideSubscriptionsParams & { dryRun?: false | undefined }, options?: ResourceRequestOverrides): Promise<void>;
  overrideSubscriptions(params: ItemOverrideSubscriptionsParams, options?: ResourceRequestOverrides): Promise<void | DryRunPlan>;
  async overrideSubscriptions(params: ItemOverrideSubscriptionsParams, options?: ResourceRequestOverrides): Promise<void | DryRunPlan> {
    const plan = normalizeOverrideSubscriptionsPlan(params);
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    if (params.dryRun === true) return planMutation(plan);
    await this.client.request<void>({
      method: "PUT",
      path: `${itemPath(params)}/subscriptions`,
      operationId: "overrideSubscriptions",
      expectedStatuses: [200],
      body: plan.body,
      responseType: "void",
    }, { ...options, idempotencyKey });
  }

  async delete(params: ItemDeleteParams, options?: ResourceRequestOverrides): Promise<void> {
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    await this.client.request<void>(
      {
        method: "DELETE",
        path: itemPath(params),
        operationId: "deleteItem",
        expectedStatuses: [200],
        responseType: "void",
      },
      { ...options, idempotencyKey },
    );
  }

  /**
   * Replaces the stored value of one field on one item.
   *
   * `body.value` is required. The live API reads a body without `value` as
   * `{ value: null }` and clears the field (observed 2026-11-29), so a body
   * that would be serialized without it is rejected with a `TypeError` before
   * any request. Pass `{ value: null }` to clear the field deliberately.
   */
  async updateField(params: ItemUpdateFieldParams, options?: ResourceRequestOverrides): Promise<ItemShape> {
    const body = fieldValueBody(params.body);
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    return requestObject<ItemShape>(
      this.client,
      {
        method: "PATCH",
        path: `${itemPath(params)}/fields/${pathSegment(params.itemFieldKey)}`,
        body,
        operationId: "updateItemField",
        expectedStatuses: [200],
      },
      { ...options, idempotencyKey },
    );
  }

  updateFields(params: ItemUpdateFieldsParams & { dryRun: true }, options?: ResourceRequestOverrides): Promise<DryRunPlan>;
  updateFields(params: ItemUpdateFieldsParams & { dryRun?: false | undefined }, options?: ResourceRequestOverrides): Promise<ItemShape>;
  updateFields(params: ItemUpdateFieldsParams, options?: ResourceRequestOverrides): Promise<ItemShape | DryRunPlan>;
  async updateFields(params: ItemUpdateFieldsParams, options?: ResourceRequestOverrides): Promise<ItemShape | DryRunPlan> {
    const normalized = normalizeItemUpdateFieldsPlan(params);
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    if (params.dryRun === true) {
      return planMutation(normalized);
    }
    return requestObject<ItemShape>(
      this.client,
      {
        method: "PATCH",
        path: `${itemPath(params)}/fields`,
        body: normalized.body,
        operationId: "updateItemFields",
        expectedStatuses: [200],
      },
      { ...options, idempotencyKey },
    );
  }

  iterate(params: ItemIteratorParams, options?: ResourceRequestOverrides): PaginatedIterator<ItemShape> {
    const { limit, pageSize, ...query } = params;
    return paginate<ItemShape>(
      async ({ page, pageSize }) => {
        const res = await this.list({ ...query, page, pageSize }, options);
        return { data: res.data, hasMore: res.hasMore, raw: res };
      },
      { pageSize, limit },
    );
  }

  async listAll(params: ItemIteratorParams, options?: ResourceRequestOverrides): Promise<ItemShape[]> {
    const out: ItemShape[] = [];
    for await (const i of this.iterate(params, options)) out.push(i);
    return out;
  }
}

function planMutation(normalized: {
  operationId: string;
  targetIds: Readonly<Record<string, string>>;
  body: Readonly<Record<string, unknown>>;
  writeCount: number;
  requiresLiveResolution: boolean;
}): DryRunPlan {
  return Object.freeze({
    dryRun: true as const,
    operation: normalized.operationId,
    payload: Object.freeze({
      ...normalized.targetIds,
      body: normalized.body,
    }),
    targetIds: normalized.targetIds,
    writeCount: normalized.writeCount,
    requiresLiveResolution: normalized.requiresLiveResolution,
  });
}

// Decided on the serialized form, because that is what the API reads: an
// undefined, function or symbol `value` and an inherited one are all dropped.
// The body is serialized once and the copy that was judged is the one sent.
function fieldValueBody(body: unknown): object {
  const wire = body !== null && typeof body === "object" ? snapshotJson(body) : undefined;
  if (wire === null || typeof wire !== "object" || Array.isArray(wire) || !Object.hasOwn(wire, "value")) {
    throw new TypeError("body.value is required; pass { value: null } to clear the field");
  }
  return wire;
}

function itemPath(params: ItemSubscriptionsParams): string {
  return `/v1/public/spaces/${idPathSegment(params.spaceId)}/boards/${idPathSegment(params.boardId)}/items/${idPathSegment(params.itemId)}`;
}
