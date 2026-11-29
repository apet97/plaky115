// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=listItemFiles
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemId: int64Id.describe("Represents unique item identifier across the system."),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.array(z.unknown());
const output = z.object({ data: rawOutput, hasMore: z.literal(false), raw: rawOutput.optional(), rawOmitted: z.literal(true).optional() });

export const listItemFilesTool: McpToolDefinition = {
  name: "plaky_list_item_files",
  title: "List item files",
  description: "List file attachments on one Plaky item. Compact by default; includeRaw: true adds the full API payload.",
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
    const result = await request<unknown[]>({
      method: "GET",
      path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/files`,
      expectedStatuses: [200],
      operationId: "listItemFiles",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "itemFile", includeRaw: parsed.includeRaw === true });
  },
};
