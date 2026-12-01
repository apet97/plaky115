// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=archiveItemGroup
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemGroupId: int64Id.describe("Represents unique item group identifier across the system."),
});
const output = z.object({ ok: z.boolean(), receipts: z.array(z.unknown()) });

export const archiveItemGroupTool: McpToolDefinition = {
  name: "plaky_archive_item_group",
  title: "Archive item group",
  description: "Archive one Plaky item group. There is no public unarchive: an archived group is no longer listed or readable (404) and cannot be updated (403), but can still be deleted.",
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
      operation: "archiveItemGroup",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId), itemGroupId: String(parsed.itemGroupId) },
      run: async () => {
        await request<void>({
          method: "PUT",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/item-groups/${encodeURIComponent(String(parsed.itemGroupId))}/archive`,
          expectedStatuses: [200],
          responseType: "void",
          operationId: "archiveItemGroup",
        }, ctx.requestOptions);
      },
    });
    return ctx.respond({ ok: true }, { compactKind: "raw", includeReceipts: true });
  },
};
