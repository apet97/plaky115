// AUTO-GENERATED. Source: openapi/plaky115-operation-metadata.json operationId=updateItemGroup
import { z } from "zod";
import { request } from "plaky115/runtime/http.js";
import { exactJson } from "../../runtime/exact-json.js";
import { int64Id } from "../../runtime/ids.js";
import type { McpToolDefinition } from "../../runtime/types.js";

const args = z.strictObject({
  spaceId: int64Id.describe("Represents unique space identifier across the system."),
  boardId: int64Id.describe("Represents unique board identifier across the system."),
  itemGroupId: int64Id.describe("Represents unique item group identifier across the system."),
  body: exactJson(z.looseObject({ title: z.string().min(1).max(255), ranking: z.string().min(1), color: z.string() })).describe("JSON request body for Update an item group."),
  includeRaw: z.boolean().describe("Also return the original API payload as raw. When it exceeds the raw size bound, rawOmitted: true is returned instead.").optional(),
});
const rawOutput = z.looseObject({});
const output = rawOutput.extend({ receipts: z.array(z.unknown()) });

export const updateItemGroupTool: McpToolDefinition = {
  name: "plaky_update_item_group",
  title: "Update item group",
  description: "Replace the title, color and ranking of one Plaky item group. color is required because the API answers HTTP 500 without it. Compact by default; includeRaw: true adds the full API payload.",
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
      operation: "updateItemGroup",
      targetIds: { spaceId: String(parsed.spaceId), boardId: String(parsed.boardId), itemGroupId: String(parsed.itemGroupId) },
      run: async () => {
        const result = await request<Record<string, unknown>>({
          method: "PUT",
          path: `/v1/public/spaces/${encodeURIComponent(String(parsed.spaceId))}/boards/${encodeURIComponent(String(parsed.boardId))}/item-groups/${encodeURIComponent(String(parsed.itemGroupId))}`,
          expectedStatuses: [200],
          body: parsed.body,
          operationId: "updateItemGroup",
        }, ctx.requestOptions);
        rawOutput.parse(result);
        return result;
      },
    });
    return ctx.respond(result, { compactKind: "itemGroup", includeReceipts: true, includeRaw: parsed.includeRaw === true });
  },
};
