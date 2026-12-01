// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=updateItemFile
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { exactJson } from "../../runtime/exact-json.js";
import { int64Id } from "../../runtime/ids.js";
import { uploadFileName } from "../../runtime/upload.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemId: int64Id.describe("Represents unique item identifier across the system."),
  itemFileId: int64Id.describe("Represents unique item file identifier across the system."),
  body: exactJson(z.looseObject({ name: z.string().min(1).max(255).superRefine(uploadFileName) })).describe("JSON request body for Update an item file."),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({});
const output = rawOutput.extend({ receipts: z.array(z.unknown()) });

export const updateItemFileTool: McpToolDefinition = {
  name: "plaky_update_item_file",
  title: "Update item file",
  description: "Rename one Plaky item file. Body: name, and optionally description. Compact by default; includeRaw: true adds the full API payload.",
  scopes: ["write"],
  sensitiveOutput: false,
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  inputSchema: args,
  outputSchema: output,
  async handler(input, ctx) {
    const parsed = args.parse(input);
    const result = await ctx.attempt.mutate({
      operation: "updateItemFile",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId), itemId: String(parsed.itemId), itemFileId: String(parsed.itemFileId) },
      run: async () => {
        const result = await request<Record<string, unknown>>({
          method: "PUT",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/files/${encodeURIComponent(String(parsed.itemFileId))}`,
          expectedStatuses: [200],
          body: parsed.body,
          operationId: "updateItemFile",
        }, ctx.requestOptions);
        rawOutput.parse(result);
        return result;
      },
    });
    return ctx.respond(result, { compactKind: "itemFile", includeReceipts: true, includeRaw: parsed.includeRaw === true });
  },
};
