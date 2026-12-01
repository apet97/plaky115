// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=updateItemComment
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { exactJson } from "../../runtime/exact-json.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemId: int64Id.describe("Represents unique item identifier across the system."),
  itemCommentId: int64Id.describe("Represents unique item comment identifier across the system."),
  body: exactJson(z.looseObject({ text: z.string().min(1) })).describe("JSON request body for Update item comment."),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({ reactions: z.array(z.unknown()).nullish(), replies: z.array(z.unknown()).nullish() });
const output = rawOutput.extend({ receipts: z.array(z.unknown()) });

export const updateItemCommentTool: McpToolDefinition = {
  name: "plaky_update_item_comment",
  title: "Update item comment",
  description: "Replace the text of one Plaky item comment. Body: text, and optionally repliesToId. A repeat with the same text still moves updatedAt. Compact by default; includeRaw: true adds the full API payload, including reactions and replies.",
  scopes: ["write"],
  sensitiveOutput: false,
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: args,
  outputSchema: output,
  async handler(input, ctx) {
    const parsed = args.parse(input);
    const result = await ctx.attempt.mutate({
      operation: "updateItemComment",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId), itemId: String(parsed.itemId), itemCommentId: String(parsed.itemCommentId), ...(parsed.body?.["repliesToId"] != null ? { repliesToId: int64Id.parse(parsed.body?.["repliesToId"]) } : {}) },
      run: async () => {
        const result = await request<Record<string, unknown>>({
          method: "PUT",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/comments/${encodeURIComponent(String(parsed.itemCommentId))}`,
          expectedStatuses: [200],
          body: parsed.body,
          operationId: "updateItemComment",
        }, ctx.requestOptions);
        rawOutput.parse(result);
        return result;
      },
    });
    return ctx.respond(result, { compactKind: "comment", includeReceipts: true, includeRaw: parsed.includeRaw === true });
  },
};
