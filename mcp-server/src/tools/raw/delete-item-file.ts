// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=deleteItemFile
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Unique identifier of the board."),
  itemId: int64Id.describe("Represents unique board identifier across the system."),
  itemFileId: int64Id.describe("Represents unique item file identifier across the system."),
});
const output = z.object({ ok: z.boolean(), receipts: z.array(z.unknown()) });

export const deleteItemFileTool: McpToolDefinition = {
  name: "plaky_delete_item_file",
  title: "Delete item file",
  description: "Delete one Plaky item file by ID.",
  scopes: ["write","destructive"],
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
    await ctx.attempt.mutate({
      operation: "deleteItemFile",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId), itemId: String(parsed.itemId), itemFileId: String(parsed.itemFileId) },
      run: async () => {
        await request<void>({
          method: "DELETE",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/files/${encodeURIComponent(String(parsed.itemFileId))}`,
          expectedStatuses: [200],
          responseType: "void",
          operationId: "deleteItemFile",
        }, ctx.requestOptions);
      },
    });
    return ctx.respond({ ok: true }, { compactKind: "raw", includeReceipts: true });
  },
};
