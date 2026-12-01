// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=replaceCommentReactions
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
  body: exactJson(z.looseObject({ reactions: z.unknown().nonoptional() })).describe("JSON request body for Replace comment reactions."),
});
const rawOutput = z.looseObject({});
const output = rawOutput.extend({ receipts: z.array(z.unknown()) });

export const replaceCommentReactionsTool: McpToolDefinition = {
  name: "plaky_replace_comment_reactions",
  title: "Replace comment reactions",
  description: "Replace the current user's reactions on one Plaky item comment. Body: reactions, an array of {\"value\": \"1f44d\"} with the code point of an emoji. An empty array removes them.",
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
      operation: "replaceCommentReactions",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId), itemId: String(parsed.itemId), itemCommentId: String(parsed.itemCommentId) },
      run: async () => {
        const result = await request<Record<string, unknown>>({
          method: "PUT",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/comments/${encodeURIComponent(String(parsed.itemCommentId))}/reactions`,
          expectedStatuses: [200],
          body: parsed.body,
          operationId: "replaceCommentReactions",
        }, ctx.requestOptions);
        rawOutput.parse(result);
        return result;
      },
    });
    return ctx.respond(result, { compactKind: "raw", includeReceipts: true });
  },
};
