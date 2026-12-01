// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listItemGroups
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  page: z.number().int().min(1).max(2147483647).describe("Page number.").optional(),
  pageSize: z.number().int().min(1).max(2147483647).describe("Page size.").optional(),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({ data: z.array(z.unknown()), hasMore: z.boolean() });
const output = rawOutput;

export const listItemGroupsTool: McpToolDefinition = {
  name: "plaky_list_item_groups",
  title: "List item groups",
  description: "List item groups on one Plaky board. The API rejected pageSize above 1000 on 2026-11-29. Compact by default; includeRaw: true adds the full API payload. If rawOmitted is true, retry with a smaller pageSize.",
  scopes: ["read"],
  sensitiveOutput: false,
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: args,
  outputSchema: output,
  async handler(input, ctx) {
    const parsed = args.parse(input);
    const query = {
      ...(parsed.page !== undefined ? { page: parsed.page } : {}),
      ...(parsed.pageSize !== undefined ? { pageSize: parsed.pageSize } : {}),
    };
    const result = await request<Record<string, unknown>>({
      method: "GET",
      path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/item-groups`,
      expectedStatuses: [200],
      query,
      operationId: "listItemGroups",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "itemGroup", includeRaw: parsed.includeRaw === true });
  },
};
