import { PlakyResponseContractError } from "../runtime/errors.js";
import { validateBlobUpload } from "../runtime/upload.js";
import { requestObject, type PlakyClient } from "./client.js";
import { idPathSegment } from "./path.js";
import { resolveExplicitIdempotencyKey } from "../runtime/idempotency.js";
import { assertArrayResult } from "../runtime/pagination.js";
import type { ResourceRequestOverrides } from "../runtime/types.js";
import type { SpaceId, BoardId, ItemId, ItemFileId } from "../runtime/ids.js";
import type { ItemFileDownloadShape, ItemFileShape, OptionalInput } from "./shapes.js";
import type { components } from "../generated/types.js";
import { normalizeItemFileUpdatePlan } from "../workflows/mutation-plans.js";

export type ItemFileUpdateBody = OptionalInput<components["schemas"]["ItemFileUpdateRequest"]>;

export type ItemFileListParams = {
  spaceId: SpaceId | string | number;
  boardId: BoardId | string | number;
  itemId: ItemId | string | number;
};

export type ItemFileGetParams = ItemFileListParams & {
  itemFileId: ItemFileId | string | number;
};

export type ItemFileUploadParams = ItemFileListParams & {
  file: Blob;
  fileName?: string | undefined;
  /** Media type of the file part. Defaults to the type of the Blob. */
  contentType?: string | undefined;
  idempotencyKey?: string | undefined;
};

export type ItemFileUpdateParams = ItemFileGetParams & {
  body: ItemFileUpdateBody;
  idempotencyKey?: string | undefined;
};

export type ItemFileDeleteParams = ItemFileGetParams & {
  idempotencyKey?: string | undefined;
};

export class ItemFilesResource {
  constructor(private readonly client: PlakyClient) {}

  async list(params: ItemFileListParams, options?: ResourceRequestOverrides): Promise<ItemFileShape[]> {
    const response = await this.client.request<unknown>(
      {
        method: "GET",
        path: itemFilesPath(params),
        operationId: "listItemFiles",
        expectedStatuses: [200],
      },
      options,
    );
    return assertArrayResult<ItemFileShape>(response, "listItemFiles");
  }

  async upload(params: ItemFileUploadParams, options?: ResourceRequestOverrides): Promise<ItemFileShape> {
    const source = params.file;
    const { mediaType, fileName } = validateBlobUpload(source, params.fileName, params.contentType);
    const body = new FormData();
    const file = source.type === mediaType
      ? source
      : new Blob([source], { type: mediaType });
    body.append("file", file, fileName);

    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    return requestObject<ItemFileShape>(
      this.client,
      {
        method: "POST",
        path: itemFilesPath(params),
        body,
        operationId: "uploadItemFile",
        requireCreatedId: true,
        expectedStatuses: [201],
      },
      { ...options, idempotencyKey },
    );
  }

  async get(params: ItemFileGetParams, options?: ResourceRequestOverrides): Promise<ItemFileShape> {
    return requestObject<ItemFileShape>(
      this.client,
      {
        method: "GET",
        path: itemFilePath(params),
        operationId: "getItemFile",
        expectedStatuses: [200],
      },
      options,
    );
  }

  async getDownload(params: ItemFileGetParams, options?: ResourceRequestOverrides): Promise<ItemFileDownloadShape> {
    return this.getDownloadLink(params, options);
  }

  async getDownloadLink(params: ItemFileGetParams, options?: ResourceRequestOverrides): Promise<ItemFileDownloadShape> {
    const result = await requestObject<ItemFileDownloadShape>(
      this.client,
      {
        method: "GET",
        path: `${itemFilePath(params)}/download`,
        operationId: "getItemFileDownload",
        sensitiveOutput: true,
        expectedStatuses: [200],
      },
      options,
    );
    const url = typeof result.url === "string" ? URL.parse(result.url) : null;
    if (url?.protocol !== "https:" || !url.hostname) throw new PlakyResponseContractError("getItemFileDownload", "/url");
    if (result.expiresInSeconds !== undefined) {
      try {
        idPathSegment(result.expiresInSeconds);
      } catch {
        throw new PlakyResponseContractError("getItemFileDownload", "/expiresInSeconds");
      }
    }
    return {
      url: result.url!,
      ...(result.expiresInSeconds !== undefined ? { expiresInSeconds: result.expiresInSeconds } : {}),
    };
  }

  async update(params: ItemFileUpdateParams, options?: ResourceRequestOverrides): Promise<ItemFileShape> {
    const normalized = normalizeItemFileUpdatePlan(params);
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    return requestObject<ItemFileShape>(
      this.client,
      {
        method: "PUT",
        path: itemFilePath(params),
        body: normalized.body,
        operationId: "updateItemFile",
        expectedStatuses: [200],
      },
      { ...options, idempotencyKey },
    );
  }

  async delete(params: ItemFileDeleteParams, options?: ResourceRequestOverrides): Promise<void> {
    const idempotencyKey = resolveExplicitIdempotencyKey(params, options);
    await this.client.request<void>(
      {
        method: "DELETE",
        path: itemFilePath(params),
        operationId: "deleteItemFile",
        expectedStatuses: [200],
        responseType: "void",
      },
      { ...options, idempotencyKey },
    );
  }
}

function itemFilesPath(params: ItemFileListParams): string {
  return `/v1/public/spaces/${idPathSegment(params.spaceId)}/boards/${idPathSegment(params.boardId)}/items/${idPathSegment(params.itemId)}/files`;
}

function itemFilePath(params: ItemFileGetParams): string {
  return `${itemFilesPath(params)}/${idPathSegment(params.itemFileId)}`;
}
