// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=moveItemToGroup
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { exactJson } from "../../runtime/exact-json.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemId: int64Id.describe("Represents unique item identifier across the system."),
  body: exactJson(z.looseObject({ itemGroupId: z.union([z.string(), z.number()]).refine(value => int64Id.safeParse(value).success) })).describe("JSON request body for Move item to group."),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({ fields: z.array(z.unknown()).optional() });
const output = rawOutput.extend({ receipts: z.array(z.unknown()) });

export const moveItemToGroupTool: McpToolDefinition = {
  name: "plaky_move_item_to_group",
  title: "Move item to group",
  description: "Move an item to the specified destination group. Each call repositions the item: its ranking changes even when it is already in the destination group. Compact by default; includeRaw: true adds the full API payload, including field values.",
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
      operation: "moveItemToGroup",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId), itemId: String(parsed.itemId), itemGroupId: int64Id.parse(parsed.body?.["itemGroupId"]) },
      run: async () => {
        const result = await request<Record<string, unknown>>({
          method: "PATCH",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/items/${encodeURIComponent(String(parsed.itemId))}/group`,
          expectedStatuses: [200],
          body: parsed.body,
          operationId: "moveItemToGroup",
        }, ctx.requestOptions);
        rawOutput.parse(result);
        return result;
      },
    });
    return ctx.respond(result, { compactKind: "item", includeReceipts: true, includeRaw: parsed.includeRaw === true });
  },
};
