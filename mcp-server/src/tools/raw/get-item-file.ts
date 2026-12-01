// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=getItemFile
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemId: int64Id.describe("Represents unique item identifier across the system."),
  itemFileId: int64Id.describe("Represents unique item file identifier across the system."),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({});
const output = rawOutput;

export const getItemFileTool: McpToolDefinition = {
  name: "plaky_get_item_file",
  title: "Get item file",
  description: "Retrieve metadata for one Plaky item file. Compact by default; includeRaw: true adds the full API payload.",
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
    const result = await request<Record<string, unknown>>({
      method: "GET",
      path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/files/${encodeURIComponent(String(parsed.itemFileId))}`,
      expectedStatuses: [200],
      operationId: "getItemFile",
    }, ctx.requestOptions);
    rawOutput.parse(result);
    return ctx.respond(result, { compactKind: "itemFile", includeRaw: parsed.includeRaw === true });
  },
};
